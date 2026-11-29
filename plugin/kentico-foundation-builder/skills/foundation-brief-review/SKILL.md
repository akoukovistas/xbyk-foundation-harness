---
name: "foundation-brief-review"
description: "Runs the readiness gate on a Kentico foundation brief (kfb ready), explains READINESS.md's groups to the owner, asks only the decisions readiness says the owner must make (detected languages, second channel, conflicts, placeholder copy), records each answer with kfb confirm, and loops until the brief is ready to build. Use after importing inputs, after any edit to the brief, or when compile or build refuses a brief as stale or not ready."
argument-hint: "[brief-folder]"
compatibility: "Requires the kfb foundation tool (KFB_HOME)."
---

# Brief review: ready and confirm

`kfb ready` is the quality gate between the inputs and the build. Its verdict holds only for the exact brief it checked: any edit makes it stale, and compile and build refuse a stale or not-ready brief. Read `../_shared/references/kfb.md` first.

## Steps

1. **Run readiness** and parse the JSON:

   ```text
   kfb ready --brief "{brief}" --json
   ```

   The report has `verdict` (`ready`, `ready-with-warnings`, `not-ready`), `counts`, `checks[]` (R-01 to R-12 with `passed`, `warnings`, `failed`, `skipped`), and `findings[]` with `check`, `group`, `severity`, `message`, and optional `where` and `answer`. Exit 1 means not ready. The same content is in `readiness/READINESS.md` for the owner to read.

2. **Explain the three groups** to the owner, in this order:

   | Group | `group` | Meaning | Who acts |
   |---|---|---|---|
   | You must decide | `decide` | A decision only the owner can make. Always blocks until recorded | The owner answers; you record it |
   | You should fix | `fix` | Something wrong in the brief. `blocker` stops the build; `warning` does not | You fix it with the owner, through the skill that owns the input |
   | FYI | `fyi` | Recorded facts: confirmations made, generated references, unbound pages | Nobody; mention what matters |

   A check reported `skipped` was not run (not implemented yet); never describe it as passed.

3. **Ask each decision, one at a time, in plain words.** Use the finding's message, name exactly what was detected, and offer the answers the tool accepts. Never suggest a default and never answer for the owner.

   | Decision (check) | Ask | Record with |
   |---|---|---|
   | Extra languages (R-08) | "The source also serves {detected}. Which extra languages should the build include: some of these, or none?" | `kfb confirm --brief "{brief}" --languages {c,c}` or `--languages none` |
   | Second channel (R-08) | "The source points at {candidates}. What should stage 04 build: that site, a regional variant, a channel you describe, or none?" | `--second-channel {url}`, `regional`, `none`, or `brief --second-channel-brief {file}` (write the owner's description to the file first) |
   | Placeholder copy (R-07) | "These pages have placeholder text: {list}. Can you supply real copy, or should the build go ahead with the placeholders?" | Real copy goes through the input skill; only an explicit go-ahead is `--placeholders accept` |
   | Source conflict (R-11) | "{topic}: {options}. Which is right?" | `kfb resolve --brief "{brief}" --conflict {id} --keep {option number or source id} --note "{owner's words}" --json`. Option 1 is what the brief holds now; another option of a page copy or file conflict is swapped in by the command; for any other option, edit the brief with the owner first and add `--edited` (the command refuses without it and says where the edit goes) |

   Add `--note "{owner's words}"` to `kfb confirm` when the owner gave a reason. Ask only what readiness lists under "You must decide": when nothing was detected, there is nothing to ask. Content-rights confirmation is not part of readiness; do not ask for it.

4. **Fix blockers** with the skill that owns the input: content model (`foundation-content-model`), design references (`foundation-design-reference`), page copy and routes (`foundation-import`, or the input skill that staged them). Each finding's `answer` says what to do. Do not hand-edit generated files to silence a check.

5. **Run readiness again** after every confirmation or fix, until the verdict is `ready` or `ready-with-warnings`. Show the owner the remaining warnings and let them decide whether to fix them before building.

## Report back

The verdict, each decision with the owner's answer as recorded, blockers fixed and by which skill, warnings left, and the brief hash prefix the verdict is bound to. Next: `foundation-build`.

## Failure handling

- `scope.json says ... but confirmations[] has no record of it`: scope was hand-edited. Ask the owner the question again and record the answer with `kfb confirm`.
- `kfb confirm` rejects a culture or channel value (exit 2): show the owner the accepted forms and ask again; never correct their answer silently.
- A precompiled brief (a POC run in passthrough mode) is judged on its compiled stage specs; its fixes belong in the POC run, then a new import.
