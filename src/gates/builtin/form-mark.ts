// Gates that submit forms (e2e, forms) leave the database as they found it (POC Get-FormSubmissionMark /
// Restore-FormSubmissionMark, scripts/modules/gates.psm1 @ acc30b4): the records they created and each form's
// submission counter, which cms.form serializes. Otherwise the test submissions ship in the database and the counter
// dirties the CI repository for the next pass (ci-store also tolerates the counter, for submissions made elsewhere).
import { psString } from '../../core/json.ts';
import type { RunBuiltinGate } from '../../pipeline/contracts.ts';
import { quoteSqlName, runSql, sqlTargetForWorkspace } from '../../platform/sql/index.ts';
import { readWorkspaceSecret } from '../../workspace/secrets.ts';
import { readGateWorkspaceInfo } from './common.ts';

export interface FormSubmissionMark {
  formId: number;
  formItems: number;
  table: string;
  identityColumn: string;
  maxId: number;
}

type Query = (sql: string) => Promise<Record<string, unknown>[]>;

/** Each Form Builder form's submission counter and highest record id. */
export async function getFormSubmissionMark(query: Query): Promise<FormSubmissionMark[]> {
  const forms = await query(`SELECT f.FormID, f.FormItems, c.ClassTableName,
  (SELECT ic.name FROM sys.identity_columns ic WHERE ic.object_id = OBJECT_ID(c.ClassTableName)) AS IdentityColumn
FROM CMS_Form f JOIN CMS_Class c ON c.ClassID = f.FormClassID`);
  const marks: FormSubmissionMark[] = [];
  for (const form of forms) {
    const identityColumn = psString(form.IdentityColumn);
    if (!identityColumn) continue;
    const table = psString(form.ClassTableName);
    const maxId = Number((await query(`SELECT ISNULL(MAX(${quoteSqlName(identityColumn)}), 0) AS N FROM ${quoteSqlName(table)}`))[0]?.N ?? 0);
    marks.push({ formId: Number(form.FormID), formItems: Number(form.FormItems ?? 0), table, identityColumn, maxId });
  }
  return marks;
}

/** Deletes the form records created since the mark and puts each form's submission counter back. */
export async function restoreFormSubmissionMark(query: Query, marks: readonly FormSubmissionMark[]): Promise<void> {
  for (const mark of marks) {
    await query(`DELETE FROM ${quoteSqlName(mark.table)} WHERE ${quoteSqlName(mark.identityColumn)} > ${mark.maxId};
UPDATE CMS_Form SET FormItems = ${mark.formItems} WHERE FormID = ${mark.formId};`);
  }
}

/** The gate, with the forms' submissions undone afterwards. A workspace without a database runs the gate as is. */
export function undoingFormSubmissions(gate: RunBuiltinGate): RunBuiltinGate {
  return async (context) => {
    let query: Query | null = null;
    let marks: FormSubmissionMark[] = [];
    try {
      const info = await readGateWorkspaceInfo(context.workspacePath);
      const database = psString(info.databaseName);
      if (database) {
        const target = sqlTargetForWorkspace(info, await readWorkspaceSecret(context.workspacePath).catch(() => null));
        query = async (sql) => (await runSql(target, sql, { database, logFile: `${context.logPath}.formmark.log` })).rows;
        marks = await getFormSubmissionMark(query);
      }
    } catch {
      query = null;
    }
    try {
      return await gate(context);
    } finally {
      if (query && marks.length > 0) await restoreFormSubmissionMark(query, marks);
    }
  };
}
