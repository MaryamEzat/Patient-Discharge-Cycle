# Web resource migration report — Patient Discharge

Generated: 2026-12-01 · Source: Power Apps Code App · Output: `Webresource/index.html` (1,331 KB, single file)

## Result
⚠️ **Ready to upload, with two items to check.** Every feature was transferred. Two need a quick check after upload (see "Behaviour differences to check"): the Exit Permit pop-up window and security roles.

## How to upload
1. In **aemara** (`https://aemara.crm4.dynamics.com`), open **Solutions → your solution → New → More → Web resource**.
2. Display name: `Patient Discharge`. Name: e.g. `<prefix>_/patientdischarge/index.html` (any name ending in `.html`).
3. Type: **Webpage (HTML)**. Upload `Webresource/index.html`. Save, then **Publish**.
4. Open it directly at `https://aemara.crm4.dynamics.com/WebResources/<name>`, or add it to a model-driven app's site map (Subarea → Web resource).

## Cross-environment calls
The Code App runs in its home environment (`org998df960`, environmentId `cd78a59b-…` in `power.config.json`) but reads and writes all data in **https://aemara.crm4.dynamics.com**. It does this through 6 `…WithOrganization` call sites in `src/services/dataverseAdapter.ts` (list, get, create, update, file upload, file download). In the web resource these calls now go to **the environment that hosts the web resource**, through the Dataverse Web API (`/api/data/v9.2/…`). No cross-environment call is made.

> **Upload the web resource into https://aemara.crm4.dynamics.com.** That is where the app's data lives.
> If you upload it anywhere else (including `org998df960`), the app reads and writes that other environment's tables instead.

The org URL is not in a separate config module. It is the constant `TARGET_DATAVERSE_ORG_URL` inside `src/services/dataverseAdapter.ts`, so it is replaced at build time by a source patch, not by a file redirect:

| Patch (in `Webresource/kit/vite.webresource.config.ts` → `SOURCE_PATCHES`) | Effect |
|---|---|
| `src/services/dataverseAdapter.ts`: `TARGET_DATAVERSE_ORG_URL` → `window.location.origin` | The `…WithOrganization` calls (which the data shim ignores anyway) and the **"open full record" links** (`platformService.recordUrl` → `RecordLink`) point to the hosting environment's `main.aspx`. |
| `src/services/exitPermitService.ts`: `"assets/andalusia-hospitals-bw.png"` → inline data URI | The Exit Permit print preview keeps its logo (see below). |

The source files are not edited. If either file is refactored so a patch no longer matches, the build stops with an error that names the patch, rather than quietly shipping the aemara URL or a broken logo. The `VITE_DATAVERSE_ORG_URL` environment variable has no effect on the web resource build.

## What was converted
| Code App piece | In the web resource |
|---|---|
| `@microsoft/power-apps/data` (Dataverse connector `ListRecords/GetItem/CreateRecord/UpdateRecord…WithOrganization`) | Dataverse Web API, same environment, the signed-in user's session |
| File column upload/download (`UpdateEntityFileImageFieldContent…`, `GetEntityFileImageFieldContent…`), the Discharge Activity attachments | Web API file column `PATCH`/`GET …/$value`, same environment |
| `@microsoft/power-apps/app` `getContext()` (user header, team membership) | `WhoAmI` + `systemusers` lookup (fullName, objectId, UPN); `dataverseOrgUrl` = current origin |
| `public/assets/andalusia-hospitals-bw.png` (Exit Permit logo, loaded by relative path) | Inlined as a base64 data URI at build time (~316 KB of the file size) |

The app uses no other connectors (no Office 365 Users, SQL, SharePoint, …).

## Could not transfer
Nothing. Every feature was transferred.

## Behaviour differences to check
- **Exit Permit preview pop-up** (`src/services/exitPermitService.ts:338,348`, triggered from `PatientWorkspacePage.tsx:289`): opens a blank pop-up with `window.open("", "_blank", "popup=yes…")` and writes the permit into it. This works when the web resource is opened directly. Inside a model-driven app the page runs in an iframe, so check once that the pop-up opens there. If the browser blocks it, the app already shows "Allow pop-ups to open the Exit Permit preview."
- **"Open full record" links** (`RecordLink`) open `main.aspx` of the hosting environment in a new tab (`target="_blank"`). Same as before when the web resource is hosted in aemara.
- **Security changes shape.** The Code App acted through a Dataverse connection. The web resource acts as the signed-in user in aemara. Users need security roles in aemara with the right privileges on: `crad2_patientdischarge`, `crad2_dischargeactivity` (including its file column), `and_earlydischarge`, `and_earlydischarge_ipdvisits`, `and_inpatientlist`, `and_whatsappnotification`, `and_delayreasons`, `ipd_visit`, `ipd_patient`, `team`, `systemuser` (read).
- **Ownership / business units** are evaluated in aemara under the user's own roles, so record visibility follows each user's role and BU depth there.
- **App ID / app settings**: not used by the app; nothing changes.
- **File size**: 1.33 MB (548 KB gzip), well under the default 5 MB web resource limit.
- **Uncommitted changes**: the build used the working tree as it was on 2026-12-01, including the uncommitted edits to `ActivityPanel`, `ActivityTimeline`, `DischargeState`, `PatientWorkspacePage`, `WorklistPage` and `activityService`. Rebuild after any further change.

## Files written
Everything is in one folder, `Webresource/`:
- `Webresource/index.html`: the web resource (upload this one file)
- `Webresource/MIGRATION-REPORT.md`: this report
- `Webresource/kit/`: build kit (shims + Vite config with `SOURCE_PATCHES`). Rebuild any time with `npm run build:webresource`.

Outside the folder only `package.json` changed: `build:webresource` script and `vite-plugin-singlefile` dev dependency. The normal `build` script and the Code App itself are unchanged.

## Checks run
- Build: ok, one output file (`Webresource/index.html`); no `aemara` URL and no `assets/…png` path left in the output.
- Smoke test (headless Chromium, page served as `https://contoso-test.crm4.dynamics.com/WebResources/…`, mocked Web API, 2 test discharge rows): rendered yes, console errors 0, page errors 0, calls to other orgs 0, external calls 0, referenced sibling files 0. After selecting **Egypt** in the country picker, the worklist loaded both rows. All 16 Dataverse calls (`WhoAmI`, `systemusers`, `teams`, `crad2_patientdischarges`, `crad2_dischargeactivities`) were relative `/api/data/v9.2/…` calls to the hosting org.
- Not tested in the smoke test: writes (create/update/file upload) and the Exit Permit pop-up. These use the same Web API path as the reads, but check them once after upload.
