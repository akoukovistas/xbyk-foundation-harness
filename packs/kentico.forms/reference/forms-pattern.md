# Forms in Xperience by Kentico: the pattern and its traps

Read this before creating a form. Every trap below has cost a build a fix pass or looks right and is wrong.

## 1. Create forms with the Management MCP `Form` tools

The harness updated the project to Xperience 31.10.x before this stage, because the `Form` tool group arrived in
31.10.0. If `create_form` is missing from your tools, stop and say so in your final message; do not fall back to
writing `BizFormInfo` in C# or hand-editing CI files.

1. `list_form_available_field_types` once: the identifiers of the field types this project offers. Map the spec's
   component names to them (Text -> text input, Email -> email input, Text area, Drop-down list, Radio buttons,
   Checkboxes, Single checkbox, Number, Upload file, Consent agreement, U.S. phone number). `get_form_field_type`
   gives a type's own properties (options of a selector, for example).
2. `create_form` with the spec's display name and **code name exactly as the spec gives it** (letters, digits, `_`;
   the gates look it up by that name). New forms have no fields.
3. `create_form_field` once per field, **in the spec's order** (each call appends to the end). Field `name` = the
   spec's field name, `label` = its label, `required` = its flag (see forms.md on "no"), placeholder when the spec
   has one, options for selectors in the spec's order.
4. `update_form` for the submit button text the spec gives.
5. `get_form` to read it back and compare with the spec before you move on.

What the tools cannot do, and what that means here:
- Validation rules cannot be added. The Email field type validates the address format itself; do not add a custom
  validation rule through code to make up for it. If the source clearly needs one, list it in the follow-up.
- A field type `list_form_available_field_types` does not offer (or a spec field listed under `unsupportedFields`)
  is **not** approximated with another component. Create every other field and put the missing one in the
  follow-up document with the reason. The form still ships.
- Notifications, autoresponders and automation processes are not in the tools; section 4 covers notifications.
- Featured fields are not offered; add the basic field of the same type.
- Submissions cannot be read through the tools. To check that a submission is stored, use the site (submit it) and
  the Forms application, or a read-only SQL count; delete any test submission you create.
- Deleting a form or field deletes its submissions. Ask for nothing destructive; a wrong field is fixed with
  `update_form_field`, or deleted and re-added before any real data exists.

The CI repository picks the forms up when the ci-store gate serializes (`cms.form` and the form's `bizform.*`
class). Never hand-write those XML files.

## 2. Show forms with the system Form widget

- **Site-wide form** (a footer sign-up on every page): render the widget in the shared layout or the partial that
  draws that band:

  ```cshtml
  @using Kentico.Forms.Web.Mvc.Widgets
  @using Kentico.Xperience.Admin.Base.Forms
  @{
      var properties = new FormWidgetProperties
      {
          SelectedForm = new List<ObjectRelatedItem> { new() { ObjectCodeName = "<FormCodeName>" } },
          AfterSubmitMode = FormAfterSubmitModeConstants.DISPLAY_MESSAGE,
          AfterSubmitDisplayText = "<the after-submit message>",
      };
  }
  <standalone-widget widget-type-identifier="@SystemComponentIdentifiers.FORM_WIDGET_IDENTIFIER" widget-properties="properties" />
  ```

  Keep the code name and message in one place (a constant or the site-wide copy item); a form renamed in one place
  and not the other renders nothing.
- **Page form**: a Form widget in the page's Page Builder zone at the spot the source shows it (WebPagePageBuilder
  `add_page_builder_widget` with the form selected), or the page template renders it like the site-wide case when
  that page has no zone there.
- The Form widget submits with the **Page Builder scripts**. Every page that shows a form must render
  `<page-builder-scripts />` and `<page-builder-styles />` (or the `Html.Kentico()` equivalents) even when the page
  has no editable area; without them the submit button posts a full page and the after-submit message never shows.
- Do not fork, copy or re-implement the Form widget or its view. Remove any earlier hand-rolled form (a controller
  action that inserts `BizFormItem`, a custom POST route, a view model that carries a form code name) in the same
  change that puts the widget in its place, and remove its now-unused resource strings and tests.

## 3. Make it look like the source

The Form widget's markup is configured, not rewritten:

- `FormWidgetRenderingConfiguration.Default`: the wrapper around the form, `FormHtmlAttributes`,
  `SubmitButtonHtmlAttributes` (the button's classes).
- `FormFieldRenderingConfiguration.Widget`: `RootConfiguration`, `LabelHtmlAttributes`, `EditorHtmlAttributes`,
  `EditorWrapperConfiguration`, `ComponentWrapperConfiguration`, `ColonAfterLabel`.
- `FormFieldRenderingConfiguration.GetConfiguration.Execute` / `FormWidgetRenderingConfiguration.GetConfiguration.Execute`
  for per-form or per-field changes (a visually hidden label on one form, `autocomplete` attributes by field name).

Register them once at application start. Then style with the site's own classes and tokens: field height, border,
radius, placeholder colour, focus ring, the button's colour, case and hover, and the grid the fields sit in (two
fields side by side on desktop if the source does that). A label the source hides visually stays in the markup as a
visually hidden label: every field keeps an accessible name.

Validation messages (`field-validation-error`) and the after-submit message are styled too; check both states.

## 4. Notifications: a placeholder the owner replaces

Form submission notifications go to **administration users** (Notifications application: event type *Form
submission*, the forms, recipient users with View permission for Forms, a template, a sender). Without an owner
brief (`forms.notifications` = `placeholder`):

- One role, `Forms notification recipients`, with only the View permission for the Forms application.
- One user, `forms-placeholder`, email exactly the spec's `placeholderEmail` (`placeholder@example.com`), in that
  role, **disabled** so nothing is ever sent to it, with a long random password nobody keeps.
- One form submission notification per form (or one covering all forms), recipient that user only, subject starting
  `[PLACEHOLDER - replace recipient]`, content listing the submitted data (`{{FormData}}`) and the link
  (`{{FormLink}}`). Sender: the notification's default sender; no other address anywhere.
- No autoresponder, no automation process.

Create these with the documented APIs (`RoleInfo` and its Forms permission, `UserInfo`, `UserRoleInfo`,
`NotificationEmailInfo`, `NotificationEmailFormInfo`, `NotificationEmailUserInfo`) in code that runs **once**: a
Development-only endpoint or command you call, then delete in the same change. The CI repository keeps the objects.
Never make it a start-up task: it would recreate the placeholder after the owner deletes it.

With a brief, configure exactly what it names instead, and still list anything it leaves open in the follow-up.

## 5. The owner's follow-up: `docs/FORMS-FOLLOW-UP.md`

A checklist for the person who takes the site over (it travels in the hand-over package). One `- [ ]` item per
entry in the spec's `forms.followUps`, plus anything you could not build. Say plainly, near the top, that
`placeholder@example.com` is a placeholder and every notification must get a real recipient before the site takes
real submissions. Name each form, each unsupported field by its label, reCAPTCHA where the source used it, and each
external form by its host. Plain language: no tool, stage or harness names.

## 6. reCAPTCHA

reCAPTCHA keys are set per website channel (Channel management > Channel settings) and belong to the owner. Without
keys in the brief, do not add a reCAPTCHA field: an unconfigured one blocks every submission. The follow-up says the
source used one and where the keys go.

## 7. Tests

- e2e (`tests/e2e/forms.spec.ts`): for each form, on its first page: submit empty and expect a required-field
  message for each required field; fill valid values and expect the after-submit message in place of the form. Use
  a clearly fake address (`e2e-<timestamp>@example.com`). Read the forms from `tests/e2e/forms.json`
  if you generate one from the spec, never from a second hand-typed list.
- The forms gate does the same submission itself and counts the stored record in SQL, then deletes it.
- The `e2e` and `forms` gates undo their own submissions: the records and the form's submission counter, which
  `cms.form` serializes. A submission you make by hand (Playwright MCP, curl) is not undone: its record stays in the
  database the owner receives. Check forms through the e2e suite or the forms gate instead, or delete the record in
  the Forms application afterwards.
