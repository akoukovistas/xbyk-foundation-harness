import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getFormSubmissionMark, restoreFormSubmissionMark } from '../../src/gates/builtin/form-mark.ts';

test('form mark: records the counter and highest id per form, then deletes newer records and restores the counter', async () => {
  const sent: string[] = [];
  const query = async (sql: string) => {
    sent.push(sql);
    if (sql.includes('FROM CMS_Form f')) {
      return [
        { FormID: 3, FormItems: 2, ClassTableName: 'Form_Contact', IdentityColumn: 'ContactID' },
        { FormID: 4, FormItems: 0, ClassTableName: 'Form_Broken', IdentityColumn: null },
      ];
    }
    if (sql.includes('MAX(')) return [{ N: 17 }];
    return [];
  };
  const marks = await getFormSubmissionMark(query);
  assert.deepEqual(marks, [{ formId: 3, formItems: 2, table: 'Form_Contact', identityColumn: 'ContactID', maxId: 17 }]);

  sent.length = 0;
  await restoreFormSubmissionMark(query, marks);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /DELETE FROM \[Form_Contact\] WHERE \[ContactID\] > 17;/);
  assert.match(sent[0], /UPDATE CMS_Form SET FormItems = 2 WHERE FormID = 3;/);
});
