// The database half of the KX13 adapter (src/ingest/platforms/kentico/database.ts) on canned query results: field
// definitions, class kinds, the merge with what the code read, widget usage, forms without their addresses, modules.
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { inventoryRefs } from '../../src/ingest/gates.ts';
import { classFields, formFields, isPlatformResource, kindOf, readKenticoDatabase, resourceKeyOf } from '../../src/ingest/platforms/kentico/database.ts';
import { readSourceCode } from '../../src/ingest/read-source.ts';
import { REPO_ROOT } from '../../src/packs/loader.ts';
import { resolveSqlTarget } from '../../src/platform/sql/index.ts';

const ARTICLE_DEFINITION = `<form version="2"><field column="ArticleID" columntype="integer" isPK="true" />
<field column="ArticleTitle" columnsize="200" columntype="text" visible="true"><properties><fieldcaption>Title &amp; tagline</fieldcaption></properties><settings><controlname>TextBoxControl</controlname></settings></field>
<field column="ArticleBody" allowempty="true" columntype="longtext" isinherited="true"><properties><defaultvalue>&lt;p&gt;&lt;/p&gt;</defaultvalue></properties><settings><componentidentifier>Kentico.RichText</componentidentifier></settings></field>
<field column="DocumentName" columntype="text" system="true" /></form>`;

/** Answers each of the adapter's queries by what it selects from. */
function fakeDatabase(): (sql: string) => Promise<Record<string, unknown>[]> {
  const answers: [RegExp, Record<string, unknown>[]][] = [
    [/FROM CMS_Site ORDER/, [{ SiteID: 1, SiteName: 'Acme', SiteDisplayName: 'Acme', SiteDomainName: 'admin.acme.test', SitePresentationURL: 'https://acme.test' }]],
    [/FROM CMS_SiteCulture/, [{ SiteID: 1, CultureCode: 'en-GB' }, { SiteID: 1, CultureCode: 'cs-CZ' }]],
    [/FROM CMS_SiteDomainAlias/, [{ SiteID: 1, SiteDomainAliasName: 'www.acme.test' }]],
    [/CMSDefaultCultureCode/, [{ SiteID: 1, KeyValue: 'en-GB' }]],
    [/FROM CMS_Class c LEFT JOIN/, [
      { ClassID: 1, ClassName: 'Acme.Article', ClassDisplayName: 'Article', ClassIsDocumentType: true, ClassIsCoupledClass: true, ClassHasURL: true, ClassFormDefinition: ARTICLE_DEFINITION, InheritsFrom: 'Acme.Base', ResourceName: '' },
      { ClassID: 2, ClassName: 'Acme.Faq', ClassDisplayName: 'FAQ', ClassIsDocumentType: true, ClassIsCoupledClass: true, ClassHasURL: false, ClassFormDefinition: '<form />', ResourceName: '' },
      { ClassID: 3, ClassName: 'CMS.News', ClassDisplayName: 'News', ClassIsDocumentType: true, ClassIsCoupledClass: true, ClassHasURL: true, ResourceName: '' },
      { ClassID: 4, ClassName: 'BizForm.Contact', ClassDisplayName: 'Contact', ClassIsForm: true, ClassTableName: 'Form_Acme_Contact', ClassFormDefinition: '<form><field column="Email" columntype="text" /></form>', ResourceName: '' },
      { ClassID: 5, ClassName: 'acme.pricelist', ClassDisplayName: 'Price list', ClassTableName: 'Acme_PriceList', ClassFormDefinition: '<form><field column="Price" columntype="decimal" /></form>', ResourceName: 'Acme.Pricing' },
      { ClassID: 6, ClassName: 'CMS.User', ClassDisplayName: 'User', ClassTableName: 'CMS_User', ResourceName: 'CMS.Membership' },
    ]],
    [/FROM CMS_Document d JOIN CMS_Tree t ON t.NodeID = d.DocumentNodeID GROUP BY/, [{ ClassID: 1, Culture: 'en-GB', N: 40 }, { ClassID: 1, Culture: 'cs-CZ', N: 38 }, { ClassID: 2, Culture: 'en-GB', N: 300 }]],
    [/FROM sys.tables/, [{ TableName: 'Form_Acme_Contact', N: 1200 }, { TableName: 'Acme_PriceList', N: 12 }]],
    [/OPENJSON/, [
      { Kind: 'widget', Identifier: 'Acme.Widgets.Hero', Pages: 77, Uses: 80 },
      { Kind: 'widget', Identifier: 'Acme.Widgets.Retired', Pages: 3, Uses: 3 },
      { Kind: 'section', Identifier: 'Kentico.DefaultSection', Pages: 9, Uses: 9 },
      { Kind: 'page-template', Identifier: 'Acme.ArticleTemplate', Pages: 78, Uses: 78 },
    ]],
    [/FROM CMS_Form f/, [{ FormName: 'Contact', FormDisplayName: 'Contact us', ClassName: 'BizForm.Contact', FormItems: 1200, FormLastModified: '2026-01-02T00:00:00', FormSubmitButtonText: 'Send', AfterSubmit: 'redirect', FormSendToEmail: 'web@acme.test; sales@acme.test', Autoresponder: 1 }]],
    [/FROM CMS_Resource ORDER/, [{ ResourceName: 'CMS.Content', ResourceDisplayName: 'Content' }, { ResourceName: 'Acme.Pricing', ResourceDisplayName: 'Pricing (custom)' }, { ResourceName: 'Acme.Consents', ResourceDisplayName: 'Consents (custom)' }]],
    [/FROM Media_Library/, [{ LibraryName: 'Images', LibraryDisplayName: 'Images', Files: 10, MB: 4.26 }]],
    [/FROM CMS_Attachment/, [{ N: 7 }]],
    [/FROM CMS_PageUrlPath/, [{ Culture: 'en-GB', N: 41 }, { Culture: 'cs-CZ', N: 38 }]],
    [/FROM CMS_AlternativeUrl/, [{ N: 5 }]],
  ];
  return async (sql) => {
    const answer = answers.find(([pattern]) => pattern.test(sql));
    if (!answer) throw new Error(`no canned answer for: ${sql.slice(0, 80)}`);
    return answer[1];
  };
}

describe('the KX13 database adapter', () => {
  it('reads class fields with captions, editors, defaults and inheritance, without the key and system fields', () => {
    assert.deepEqual(classFields(ARTICLE_DEFINITION), [
      { name: 'ArticleTitle', dataType: 'text', required: true, size: 200, editor: 'TextBoxControl', caption: 'Title & tagline', defaultValue: null },
      { name: 'ArticleBody', dataType: 'longtext', required: false, size: null, editor: 'Kentico.RichText', caption: null, defaultValue: '<p></p>', inherited: true },
    ]);
    assert.deepEqual(classFields(null), []);
  });

  it('reads a form\'s fields in the order its Form Builder layout shows them, with options and resolved labels', () => {
    const definition = '<form version="2"><field column="ContactID" columntype="integer" guid="00000000-0000-0000-0000-000000000000" isPK="true" />'
      + '<field column="FormInserted" columntype="datetime" guid="00000000-0000-0000-0000-000000000001" system="true" />'
      + '<field column="Email" columntype="text" guid="11111111-1111-1111-1111-111111111111" visible="true"><properties><fieldcaption>{$acme.forms.email$}</fieldcaption></properties><settings><componentidentifier>Kentico.EmailInput</componentidentifier></settings></field>'
      + '<field allowempty="true" column="Topic" columntype="text" guid="22222222-2222-2222-2222-222222222222" visible="true"><properties><fieldcaption>Topic</fieldcaption></properties><settings><componentidentifier>Kentico.DropDown</componentidentifier><DataSource>sales;Sales &amp; pricing\r\nsupport;Support</DataSource><DataSourceValueSeparator>;</DataSourceValueSeparator></settings></field>'
      + '<field allowempty="true" column="Hidden" columntype="text" guid="33333333-3333-3333-3333-333333333333"><settings><componentidentifier>DocumentFieldComponent</componentidentifier></settings></field>'
      + '<field allowempty="true" column="Campaign" columntype="text" guid="44444444-4444-4444-4444-444444444444" visible="true"><properties><fieldcaption>Campaign</fieldcaption></properties><settings><componentidentifier>Kentico.TextInput</componentidentifier></settings><visibilityconditiondata><VisibilityConditionConfiguration>\r\n  <Identifier>Kentico.NeverVisible</Identifier>\r\n  <VisibilityCondition />\r\n</VisibilityConditionConfiguration></visibilityconditiondata></field></form>';
    const layout = JSON.stringify({ editableAreas: [{ sections: [{ zones: [{ formComponents: [{ identifier: '22222222-2222-2222-2222-222222222222' }, { identifier: '11111111-1111-1111-1111-111111111111' }, { identifier: '44444444-4444-4444-4444-444444444444' }] }] }] }] });
    const strings = new Map([['acme.forms.email', 'Business email']]);
    assert.deepEqual(formFields(definition, layout, strings), [
      { name: 'Topic', label: 'Topic', component: 'Kentico.DropDown', dataType: 'text', required: false, options: [{ value: 'sales', text: 'Sales & pricing' }, { value: 'support', text: 'Support' }] },
      { name: 'Email', label: 'Business email', component: 'Kentico.EmailInput', dataType: 'text', required: true },
      { name: 'Campaign', label: 'Campaign', component: 'Kentico.TextInput', dataType: 'text', required: false, hidden: true },
    ]);
    // No layout: the visible fields, in definition order; an unresolved resource string is no label.
    assert.deepEqual(formFields(definition, null).map((f) => [f.name, f.label]), [['Email', null], ['Topic', 'Topic'], ['Campaign', 'Campaign']]);
    assert.equal(resourceKeyOf('{$acme.forms.email$}'), 'acme.forms.email');
    assert.equal(resourceKeyOf('Email'), null);
  });

  it('tells pages, reusable content, folders, forms, custom tables, module classes and the platform\'s own apart', () => {
    const page = { ClassIsDocumentType: true, ClassIsCoupledClass: true };
    assert.equal(kindOf({ ...page, ClassName: 'Acme.Article', ClassHasURL: true }), 'page');
    assert.equal(kindOf({ ...page, ClassName: 'Acme.Faq', ClassHasURL: false }), 'reusable');
    assert.equal(kindOf({ ClassIsDocumentType: true, ClassIsCoupledClass: false, ClassName: 'Acme.Folder' }), 'folder');
    assert.equal(kindOf({ ...page, ClassName: 'CMS.News', ClassHasURL: true }, 0), 'system');
    assert.equal(kindOf({ ...page, ClassName: 'CMS.File', ClassHasURL: false }, 183), 'reusable');
    assert.equal(kindOf({ ...page, ClassName: 'Ecommerce.Transformations' }), 'system');
    assert.equal(kindOf({ ClassName: 'CMS.Root', ClassIsDocumentType: true }), 'system');
    assert.equal(kindOf({ ClassIsCustomTable: true, ClassName: 'customtable.Log' }), 'custom-table');
    assert.equal(kindOf({ ClassIsForm: true, ClassName: 'BizForm.X' }), 'form');
    assert.equal(kindOf({ ClassName: 'acme.pricelist', ResourceName: 'Acme.Pricing' }), 'module-class');
    assert.equal(kindOf({ ClassName: 'CMS.User', ResourceName: 'CMS.Membership' }), 'system');
    assert.deepEqual(['', 'CMS', 'Licenses', 'CMS.Content', 'Acme.Pricing'].map(isPlatformResource), [true, true, true, true, false]);
  });

  it('merges with the code half: kinds, usage, routes kept, unregistered components, forms without addresses, modules', async () => {
    const inventory = await readSourceCode({ root: path.join(REPO_ROOT, 'fixtures', 'kx13-mini') });
    await readKenticoDatabase(inventory, { target: resolveSqlTarget('localhost'), database: 'Acme', server: 'localhost', query: fakeDatabase() });
    assert.deepEqual(inventory.coverage, { code: true, database: true });
    assert.deepEqual(inventory.source.database, { server: 'localhost', name: 'Acme' });
    assert.deepEqual(inventory.sites.map((s) => [s.codeName, s.domains, s.cultures, s.defaultCulture]), [['Acme', ['https://acme.test', 'admin.acme.test', 'www.acme.test'], ['en-GB', 'cs-CZ'], 'en-GB']]);

    const types = Object.fromEntries(inventory.contentTypes.map((t) => [t.codeName, t]));
    assert.deepEqual(Object.keys(types).sort(), ['Acme.Article', 'Acme.Faq', 'BizForm.Contact', 'CMS.News', 'CMS.User', 'acme.pricelist']);
    assert.deepEqual([types['Acme.Article'].kind, types['Acme.Article'].inherits, types['Acme.Article'].usage, types['Acme.Article'].renderedBy], ['page', 'Acme.Base', { total: 78, perCulture: { 'en-GB': 40, 'cs-CZ': 38 } }, ['ArticleController.Index']]);
    assert.deepEqual([types['Acme.Faq'].kind, types['CMS.News'].kind, types['acme.pricelist'].usage], ['reusable', 'system', { total: 12 }]);

    const usage = Object.fromEntries(inventory.components.map((c) => [`${c.kind}:${c.identifier}`, c.usage]));
    assert.deepEqual(usage, { 'page-template:Acme.ArticleTemplate': 78, 'section:Acme.Sections.TwoColumns': 0, 'widget:Acme.Widgets.Hero': 77, 'widget:Acme.Widgets.Retired': 3 });
    assert.ok(inventory.findings.some((f) => /3 page\(s\) use the widget Acme\.Widgets\.Retired, which no code registers/.test(f.message)));

    assert.deepEqual(inventory.forms, [{
      codeName: 'Contact', displayName: 'Contact us', contentType: 'BizForm.Contact', submissions: 1200, lastModified: '2026-01-02T00:00:00',
      afterSubmit: 'redirect', notificationRecipients: 2, autoresponder: true, submitText: 'Send', fields: [], source: { table: 'CMS_Form', key: 'Contact' },
    }]);
    assert.equal(JSON.stringify(inventory).includes('acme.test; sales'), false);
    assert.equal(JSON.stringify(inventory).includes('web@acme.test'), false);

    assert.deepEqual(inventory.modules.map((m) => [m.codeName, m.classes, m.code.length > 0]), [['Acme.Pricing', ['acme.pricelist'], true], ['Acme.Consents', [], false]]);
    assert.deepEqual(inventory.media, { libraries: [{ codeName: 'Images', displayName: 'Images', files: 10, megabytes: 4.3 }], attachments: 7 });
    assert.deepEqual(inventory.urls, { pathsPerCulture: { 'en-GB': 41, 'cs-CZ': 38 }, alternative: 5 });

    // Forms are decided as forms, not as their classes; the platform's own classes never.
    const refs = inventoryRefs(inventory);
    assert.ok(refs.includes('form:Contact') && !refs.includes('content-type:BizForm.Contact'));
    assert.ok(!refs.includes('content-type:CMS.User') && !refs.includes('content-type:CMS.News'));
    assert.ok(refs.includes('module:Acme.Consents') && refs.includes('site:Acme'));
  });
});
