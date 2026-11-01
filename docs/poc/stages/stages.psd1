#
# Stage manifest — data only (loaded with Import-PowerShellDataFile; no script blocks, no expressions).
# Contract: ingest/BUILD-RESOURCES-CONTRACT.md section 4.
#
# Folder convention: a stage's templates live in stages/<Id>-<Name>/, which is also the spec's stageId
# and the evidence folder name. Work-package prompts are stages/<Id>-<Name>/<Template>.
#
# Keys beyond the contract snippet (all additive, all data; see
# claude-local-artifacts/research/contract-issues-stages.md):
#   MaxRunBudgetUsd        top level — the -MaxRunBudgetUsd default from the plan's cost policy.
#   GateCatalog            top level — gate id -> how the harness runs it. Lets a manifest test prove
#                          that every name in a stage's Gates list resolves to something that exists.
#   PerLanguageBudgetUsd   stage — added to MaxBudgetUsd once per language the stage fans out over.
#   FixBudgetFraction      stage — fraction of the stage budget each fix attempt may spend (plan: 40%/30%).
#   MinorGates             stage — gates whose findings are downgraded to `minor` for this stage
#                          (plan: codegen freshness is a warning for 03 and 06, a blocker elsewhere).
#   PerLanguage            work package — fan out one session per language (03: every non-primary
#                          language; 06: every Tier-B language). Zero languages means zero sessions.
#   MinXperienceVersion    stage — the pipeline updates an older workspace to this version (packages, database,
#                          CI repository, one commit) before the stage's builders start.
#   Builds                 work package — this package may run tools/Restart-Site.ps1 and dotnet build.
#                          AT MOST ONE package per Group has Builds = $true (a group of content-only
#                          or resx-only packages has none). This replaces the contract's "only one
#                          Owns='code' package per group" rule, which cannot express stage 05 (search
#                          and map both write code, in disjoint folders, concurrently, and only the
#                          search package owns the build).
#
@{
    SchemaVersion  = 1
    MaxRunBudgetUsd = 1200

    # gate id -> runner. `node` gates live in verify/gates/<Script> and speak the CLI of contract
    # section 10; `powershell` gates are functions in scripts/modules/gates.psm1 (Harness workstream).
    GateCatalog    = @{
        mcp      = @{ Kind = 'powershell'; Function = 'Invoke-McpGate' }
        static   = @{ Kind = 'node';       Script   = 'verify/gates/static.mjs' }
        build    = @{ Kind = 'powershell'; Function = 'Invoke-BuildGate' }
        codegen  = @{ Kind = 'node';       Script   = 'verify/gates/codegen.mjs' }
        unit     = @{ Kind = 'powershell'; Function = 'Invoke-UnitGate' }
        'e2e-lint' = @{ Kind = 'node';     Script   = 'verify/gates/e2e-lint.mjs' }
        'ci-store' = @{ Kind = 'powershell'; Function = 'Invoke-CiStoreGate' }
        'ci-xml' = @{ Kind = 'node';       Script   = 'verify/gates/ci-repo.mjs' }
        boot     = @{ Kind = 'powershell'; Function = 'Invoke-BootGate' }
        smoke    = @{ Kind = 'node';       Script   = 'verify/gates/smoke.mjs' }
        search   = @{ Kind = 'node';       Script   = 'verify/gates/search.mjs' }
        e2e      = @{ Kind = 'powershell'; Function = 'Invoke-E2eGate' }
        a11y     = @{ Kind = 'powershell'; Function = 'Invoke-A11yGate' }
        design   = @{ Kind = 'node';       Script   = 'verify/gates/design.mjs' }
        chrome   = @{ Kind = 'node';       Script   = 'verify/gates/chrome.mjs' }
        forms    = @{ Kind = 'powershell'; Function = 'Invoke-FormsGate' }
    }

    Stages         = @(

        @{
            Id                    = '02'
            Name                  = 'brochure_site'
            RunWhen               = 'Always'
            MaxBudgetUsd          = 700
            BuilderTimeoutMinutes = 240
            FixTimeoutMinutes     = @(90, 60)
            FixBudgetFraction     = @(0.4, 0.3)
            MaxFixAttempts        = 2
            Model                 = 'opus'
            Effort                = 'high'
            WorkPackages          = @(
                @{ Id = '02.1'; Name = 'model';   Template = 'package-model.md.tmpl';   DependsOn = @();              Group = 'A'; Owns = 'code';    Builds = $true;  MaxBudgetUsd = 120; TimeoutMinutes = 60 }
                @{ Id = '02.2'; Name = 'code';    Template = 'package-code.md.tmpl';    DependsOn = @('02.1');        Group = 'B'; Owns = 'code';    Builds = $true;  MaxBudgetUsd = 180; TimeoutMinutes = 120 }
                @{ Id = '02.3'; Name = 'content'; Template = 'package-content.md.tmpl'; DependsOn = @('02.1');        Group = 'B'; Owns = 'content'; Builds = $false; MaxBudgetUsd = 120; TimeoutMinutes = 90 }
                # Pages compose in parallel shards of whole site sections over a running site; 02.5 owns code and the build.
                @{ Id = '02.4'; Name = 'compose-pages'; Template = 'package-compose-pages.md.tmpl'; DependsOn = @('02.2', '02.3'); Group = 'C'; Owns = 'content'; Builds = $false; MaxBudgetUsd = 50; TimeoutMinutes = 90; PageShards = 3 }
                @{ Id = '02.5'; Name = 'compose'; Template = 'package-compose.md.tmpl'; DependsOn = @('02.4'); Group = 'D'; Owns = 'code'; Builds = $true; MaxBudgetUsd = 120; TimeoutMinutes = 120; CompletedBy = @('02.4') }
            )
            Gates                 = @('static', 'build', 'codegen', 'unit', 'e2e-lint', 'ci-store', 'ci-xml', 'boot', 'smoke', 'e2e', 'a11y', 'design', 'chrome')
            MinorGates            = @()
            Judge                 = @{ Static = $true; Runtime = $true; Model = 'opus'; Effort = 'medium'; MaxBudgetUsd = 80; TimeoutMinutes = 40 }
        }

        @{
            Id                    = '03'
            Name                  = 'localization'
            RunWhen               = 'Languages'
            MaxBudgetUsd          = 250
            BuilderTimeoutMinutes = 90
            FixTimeoutMinutes     = @(45, 30)
            FixBudgetFraction     = @(0.4, 0.3)
            MaxFixAttempts        = 2
            Model                 = 'opus'
            Effort                = 'high'
            WorkPackages          = @(
                @{ Id = '03.1'; Name = 'plumbing';  Template = 'package-plumbing.md.tmpl';  DependsOn = @();       Group = 'A'; Owns = 'code';    Builds = $true;  MaxBudgetUsd = 70;  TimeoutMinutes = 60 }
                @{ Id = '03.2'; Name = 'translate'; Template = 'package-translate.md.tmpl'; DependsOn = @('03.1'); Group = 'B'; Owns = 'content'; Builds = $false; MaxBudgetUsd = 80;  TimeoutMinutes = 90; PerLanguage = $true }
                @{ Id = '03.3'; Name = 'verify';    Template = 'package-verify.md.tmpl';    DependsOn = @('03.2'); Group = 'C'; Owns = 'code';    Builds = $true;  MaxBudgetUsd = 100; TimeoutMinutes = 60 }
            )
            Gates                 = @('static', 'build', 'codegen', 'unit', 'e2e-lint', 'ci-store', 'ci-xml', 'boot', 'smoke', 'e2e', 'a11y', 'design', 'chrome')
            MinorGates            = @('codegen')
            Judge                 = @{ Static = $true; Runtime = $false; Model = 'opus'; Effort = 'medium'; MaxBudgetUsd = 60; TimeoutMinutes = 20 }
        }

        @{
            Id                    = '04'
            Name                  = 'multi_channel'
            RunWhen               = 'Always'
            MaxBudgetUsd          = 350
            BuilderTimeoutMinutes = 120
            FixTimeoutMinutes     = @(60, 45)
            FixBudgetFraction     = @(0.4, 0.3)
            MaxFixAttempts        = 2
            Model                 = 'opus'
            Effort                = 'high'
            WorkPackages          = @(
                @{ Id = '04.1'; Name = 'channel'; Template = 'package-channel.md.tmpl'; DependsOn = @();              Group = 'A'; Owns = 'code';    Builds = $true;  MaxBudgetUsd = 80;  TimeoutMinutes = 35 }
                @{ Id = '04.2'; Name = 'code';    Template = 'package-code.md.tmpl';    DependsOn = @('04.1');        Group = 'B'; Owns = 'code';    Builds = $true;  MaxBudgetUsd = 120; TimeoutMinutes = 50 }
                @{ Id = '04.3'; Name = 'content'; Template = 'package-content.md.tmpl'; DependsOn = @('04.1');        Group = 'B'; Owns = 'content'; Builds = $false; MaxBudgetUsd = 90;  TimeoutMinutes = 45 }
                @{ Id = '04.4'; Name = 'compose'; Template = 'package-compose.md.tmpl'; DependsOn = @('04.2', '04.3'); Group = 'C'; Owns = 'code';   Builds = $true;  MaxBudgetUsd = 60;  TimeoutMinutes = 35 }
            )
            Gates                 = @('static', 'build', 'codegen', 'unit', 'e2e-lint', 'ci-store', 'ci-xml', 'boot', 'smoke', 'e2e', 'a11y', 'design', 'chrome')
            MinorGates            = @()
            Judge                 = @{ Static = $true; Runtime = $true; Model = 'opus'; Effort = 'medium'; MaxBudgetUsd = 80; TimeoutMinutes = 25 }
        }

        @{
            Id                    = '05'
            Name                  = 'integrations'
            RunWhen               = 'Always'
            MaxBudgetUsd          = 450
            BuilderTimeoutMinutes = 120
            FixTimeoutMinutes     = @(60, 45)
            FixBudgetFraction     = @(0.4, 0.3)
            MaxFixAttempts        = 2
            Model                 = 'opus'
            Effort                = 'high'
            WorkPackages          = @(
                # Group A runs two concurrent code packages over disjoint folders. `search` owns the
                # build; `map` writes files and never builds or restarts.
                @{ Id = '05.1'; Name = 'search';    Template = 'package-search.md.tmpl';    DependsOn = @();               Group = 'A'; Owns = 'code'; Builds = $true;  MaxBudgetUsd = 200; TimeoutMinutes = 70 }
                @{ Id = '05.2'; Name = 'map';       Template = 'package-map.md.tmpl';       DependsOn = @();               Group = 'A'; Owns = 'code'; Builds = $false; MaxBudgetUsd = 140; TimeoutMinutes = 60 }
                @{ Id = '05.3'; Name = 'integrate'; Template = 'package-integrate.md.tmpl'; DependsOn = @('05.1', '05.2'); Group = 'B'; Owns = 'code'; Builds = $true;  MaxBudgetUsd = 110; TimeoutMinutes = 45 }
            )
            Gates                 = @('static', 'build', 'codegen', 'unit', 'e2e-lint', 'ci-store', 'ci-xml', 'boot', 'smoke', 'search', 'e2e', 'a11y', 'design', 'chrome')
            MinorGates            = @()
            Judge                 = @{ Static = $true; Runtime = $true; Model = 'opus'; Effort = 'medium'; MaxBudgetUsd = 80; TimeoutMinutes = 25 }
        }

        @{
            Id                    = '06'
            Name                  = 'admin_localization'
            RunWhen               = 'Always'
            MaxBudgetUsd          = 200
            PerLanguageBudgetUsd  = 250
            BuilderTimeoutMinutes = 60
            FixTimeoutMinutes     = @(45, 30)
            FixBudgetFraction     = @(0.4, 0.3)
            MaxFixAttempts        = 2
            Model                 = 'opus'
            Effort                = 'high'
            WorkPackages          = @(
                @{ Id = '06.1'; Name = 'tier-a';            Template = 'package-tier-a.md.tmpl';            DependsOn = @();       Group = 'A'; Owns = 'code'; Builds = $true;  MaxBudgetUsd = 120; TimeoutMinutes = 45 }
                # Tier B only: zero Tier-B languages means these three never run.
                @{ Id = '06.2a'; Name = 'translate-client';  Template = 'package-translate-client.md.tmpl';  DependsOn = @('06.1'); Group = 'B'; Owns = 'code'; Builds = $false; MaxBudgetUsd = 80;  TimeoutMinutes = 45; PerLanguage = $true }
                @{ Id = '06.2b'; Name = 'translate-server';  Template = 'package-translate-server.md.tmpl';  DependsOn = @('06.1'); Group = 'B'; Owns = 'code'; Builds = $false; MaxBudgetUsd = 80;  TimeoutMinutes = 45; PerLanguage = $true }
                @{ Id = '06.2c'; Name = 'translate-builder'; Template = 'package-translate-builder.md.tmpl'; DependsOn = @('06.1'); Group = 'B'; Owns = 'code'; Builds = $false; MaxBudgetUsd = 80;  TimeoutMinutes = 45; PerLanguage = $true }
                @{ Id = '06.3'; Name = 'merge';             Template = 'package-merge.md.tmpl';             DependsOn = @('06.2a', '06.2b', '06.2c'); Group = 'C'; Owns = 'code'; Builds = $true; MaxBudgetUsd = 80; TimeoutMinutes = 40 }
            )
            Gates                 = @('static', 'build', 'codegen', 'unit', 'e2e-lint', 'ci-store', 'ci-xml', 'boot', 'smoke', 'e2e', 'a11y')
            MinorGates            = @('codegen')
            Judge                 = @{ Static = $true; Runtime = $false; Model = 'opus'; Effort = 'medium'; MaxBudgetUsd = 60; TimeoutMinutes = 20 }
        }

        @{
            Id                    = '07'
            Name                  = 'forms'
            # The spec disables the stage when the crawl found no data-entry form.
            RunWhen               = 'Always'
            # The Management MCP's Form tools arrived in 31.10.0; an older workspace is updated before the builder starts.
            MinXperienceVersion   = '31.10.1'
            MaxBudgetUsd          = 250
            BuilderTimeoutMinutes = 90
            FixTimeoutMinutes     = @(45, 30)
            FixBudgetFraction     = @(0.4, 0.3)
            MaxFixAttempts        = 2
            Model                 = 'opus'
            Effort                = 'high'
            WorkPackages          = @(
                @{ Id = '07.1'; Name = 'forms'; Template = 'package-forms.md.tmpl'; DependsOn = @(); Group = 'A'; Owns = 'code'; Builds = $true; MaxBudgetUsd = 150; TimeoutMinutes = 90 }
            )
            # forms runs after smoke: it needs the booted site, and it deletes the records it submits before e2e runs.
            Gates                 = @('static', 'build', 'codegen', 'unit', 'e2e-lint', 'ci-store', 'ci-xml', 'boot', 'smoke', 'forms', 'e2e', 'a11y', 'design', 'chrome')
            MinorGates            = @()
            Judge                 = @{ Static = $true; Runtime = $true; Model = 'opus'; Effort = 'medium'; MaxBudgetUsd = 80; TimeoutMinutes = 25 }
        }
    )
}
