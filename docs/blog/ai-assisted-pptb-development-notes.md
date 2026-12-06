# Blog notes: how AI helps you build Power Platform ToolBox tools

Working notes for a blog post. They record how an AI coding agent (Claude Code, model Claude Opus 5.5) built the experimental "deploy through a managed solution" feature of the Managed Identity Wizard. Each entry records what the agent did, why, and what it learned, so the post can credit the work accurately.

## The problem

Environments that block unmanaged customizations reject the tool's direct Web API updates: you cannot associate a managed identity with a plugin package or assembly, or edit a managed identity. The idea from the maintainer: build a small managed solution in memory. It is named after the managed solution that owns the component, with an `Experimental` suffix, and uses that solution's publisher. It contains only the changed artifact, and the tool imports it as managed. If the experimental solution already exists with the same content, the tool imports a new patch version of it. A second mode converts unmanaged components to managed the same way.

## Activity log

### 1. Read the codebase before touching it

- Read the repository's own agent skill (`.agents/skills/pptb-tool-dev`). It covers PPTB APIs (`dataverseAPI.deploySolution`, `getImportJobStatus`), the debug loop, and the IIFE build constraint.
- Read the services (`pluginPackageService.ts`), the inspector orchestration (`PluginPackageInspector.tsx`), every dialog that saves changes (managed identity editor, picker, details popup), and the Storybook mock layer (`stories/mocks/*`), which matches exact OData query strings.
- Found every save point: create identity, update identity (in two dialogs), and associate or disassociate a component.

### 2. Drove the real PPTB desktop app through the Electron debug port

- Found PPTB installed, plus `DevToolsActivePort` in its user-data folder. Earlier sessions had used `--remote-debugging-port=9333`.
- Launched it with `open -a "Power Platform ToolBox" --args --remote-debugging-port=9333`.
- Wrote a 20-line Playwright `connectOverCDP` helper that runs JavaScript in any PPTB target: the host renderer, the modal views, or the tool's `pptb-webview://` page.
- Loaded the local tool without the native folder picker. The read-only path input in Debug → Load Local Tool was filled programmatically before clicking **Load Tool**.
- Answered PPTB's connection-picker modal (a separate `data:` page target) by clicking the right `data-connection-id`.
- Ran `window.dataverseAPI` calls inside the tool's own sandbox, with the same auth and permissions as the tool.

Takeaway for the post: the Electron debug flag turns PPTB into a scriptable test harness. The agent can exercise the real host APIs against a real environment without mocks.

### 3. Got ground truth instead of guessing the solution format

- Queried which solutions contain each plugin package (component type 10039) and plugin assembly (91), and found the managed identity component type (10032).
- Exported `albx_TestSolution` twice with the read-only `ExportSolution` action, unmanaged and managed, and diffed the results. Findings:
  - Plugin packages ship as `pluginpackages/<uniquename>/pluginpackage.xml` plus `package/<file>.nupkg`. The managed identity link is `<managedidentityid><managedidentityid>GUID</managedidentityid></managedidentityid>`.
  - Managed identities sit in `customizations.xml` under `<managedidentities><managedidentity managedidentityid="…">`.
  - `solution.xml` differs only in `<Managed>1</Managed>`. The publisher block carries the customization prefix and option value prefix.
  - Packages are not listed in `RootComponents`. Assemblies inside a package are exported inside the package, not under `SolutionPluginAssemblies`.
- Dead end, kept for honesty: no unmanaged standalone plugin assembly existed in the Dev environment, and switching the tool to a second environment needed an interactive sign-in. The agent switched back rather than prompting the user mid-task.

### 4. Experiment requested by the maintainer: change a managed artifact, export as managed

Goal: learn how Dataverse represents changes on top of managed components, and what a managed export of such a change contains.

1. **Picked a low-risk target.** The agent listed managed but customizable plugin packages, standalone assemblies and managed identities. It chose managed identity `c69166fd…`, which is owned by `msdyn_AppCopilotFeatures`, has no name, and is used by `Microsoft.PowerApps.AppCopilotFeatures.Plugins`. A name change is purely cosmetic.
2. **Read its layers first** (`msdyn_componentlayers`). It found three: the base layer `msdyn_AppCopilotFeatures`, then a second managed solution `msdyn_AppCopilotAppApplicationIdentityProd` that contains **only this managed identity** and changes **only `applicationid`**, then an `Active` layer holding `tenantid`. Microsoft already uses the pattern this feature builds: a tiny managed solution that ships one artifact to override one value.
3. **Created a throwaway unmanaged solution** `shko_MIWLayerProbe` (ShkoOnline publisher). Added the identity (type 10032) and the assembly (type 91) with `AddSolutionComponent`.
4. **Baseline export, managed and unmanaged.**
   - The managed export **omits the unmodified managed assembly entirely**. The unmanaged export contains only a stub: `<PluginAssembly … unmodified="1" />`.
   - Both list the managed parts under `MissingDependencies`, pointing at the base solution.
   - The identity was exported in full, because its Active layer carries a change.
5. **Changed the managed artifact.** Renamed the identity to `MIW layer probe`. The Active layer's `msdyn_changes` gained exactly one attribute, `name`. Updating the Microsoft assembly's description was refused by the platform (`0x80040216`), which was expected for a system assembly.
6. **Exported again and diffed.** The only difference was `<name>MIW layer probe</name>`, so the export carries the **effective, merged record**, not a delta.
7. **Cleaned up.** Set the name back to null, which restored the Active layer to exactly `tenantid`, as before. Deleted the probe solution, which removes the container but not the components. Verified both.

Lessons that shaped the design:

- Layers store only the attributes each layer changes, but solution files carry the full record. The experimental solution therefore ships the full effective record with the edit applied, and Dataverse computes the layer delta on import.
- An existing Active (unmanaged) layer still wins over a new managed layer for the attributes it touches. The import dialog therefore offers "overwrite unmanaged customizations" as an explicit, off-by-default choice.

### 5. Filled the last format gap from public sources

The Dev environment had no modifiable standalone assembly. The agent searched the web and found Tomas Pivny's post "ALM of managed identities for Dataverse plug-ins". It documents `<ManagedIdentityId>GUID</ManagedIdentityId>` inside `<PluginAssembly>`, placed before `<FileName>`. It also documents a real constraint: an assembly must already be signed in the target before an identity can be attached to it. The tool already requires a signed assembly before it offers the association.

### 6. Built and validated the service before any UI

- Wrote `src/services/experimentalSolutionService.ts`. It finds host solutions and publishers, plans the deployment (new solution, new patch version, or conflict), builds the zip in memory with zip.js, and imports it with `deploySolution`, polling `getImportJobStatus`.
- Bundled the service with esbuild into an IIFE and injected it into the running tool with Playwright's `addScriptTag`. That ran the real code against the real environment, without UI, in seconds.
- Checked the built zip against the platform's own export. `pluginpackage.xml` matched apart from line endings (CRLF in the export), and the `.nupkg` was byte-identical.
- Bug found by the real data: Microsoft's managed solutions have `isvisible = false`. A filter on visibility hid every owning solution, and only the live environment showed it.
- Refinement from the layer experiment: when a component sits in several managed solutions, default to the base layer (the owner) using `msdyn_componentlayers` order.

### 7. UI, tested in the real PPTB window

- Added an opt-in menu toggle persisted with `toolboxAPI.settings`, an "experimental" switch in every dialog that saves, and a review and import dialog.
- Drove the real UI through CDP and read screenshots after each step. This caught two visual bugs that type checks cannot see:
  - The review dialog opened *behind* the details popup, because the menu-root portal is a `zIndex: 10` stacking context.
  - Message bars were squeezed inside a scrolling flex column.
- Found and fixed two existing bugs on the paths the feature needed:
  - Inline managed identity edits from the details popup were silently dropped, because the callback read state through a stale closure.
  - "New managed identity" from the association picker never associated the new identity.
- Process lesson: the agent's Python-based edits rewrote CRLF files as LF, which turned a 390-line change into a 7,000-line diff. It noticed the diff stat, normalized the endings, and ran the same check from then on.

### 8. Course corrections from the maintainer

- "The experimental feature should be only for managed items." The agent dropped the convert-unmanaged path, limited host solutions to managed ones, and offered the switch only for managed components.
- Asked how to run a real import test, the maintainer answered with a feature: *let the user select a publisher, or create one on the fly.* The agent used a platform behavior here. Importing a solution creates its publisher if it does not exist, so a "new" publisher needs no separate unmanaged write. That matters in environments that block unmanaged customizations.

### 9. What the live environment taught us (real import attempts)

1. **Microsoft publishers are reserved.** A solution under `microsoftdynamics` failed with `0x80097602: Cab file required for importing solution … publisher name microsoftdynamics`. Solutions of Microsoft publishers must be signed by Microsoft. The tool now flags these publishers and asks for another.
2. **Credential source 3 is Microsoft-only.** With a non-Microsoft publisher the import job reported `CredentialSource = 3 is only allowed for Microsoft managed solutions`. Planning now detects it before any import.
3. **Failed imports roll back cleanly.** After both failures the agent checked the environment: no solution, no publisher, and the identity unchanged.
4. Both errors reached the user through the tool's own import-job parsing, which showed that the failure path works end to end.

### 10. The maintainer's suggestion: a non-Microsoft managed solution of our own

The maintainer suggested: "convert the ShkoOnline solution to a managed one (export as managed, import back), then try the steps with a non Microsoft solution."

- The agent read the environment to find which solution was meant. `TestNode` (publisher ShkoOnline) contained only the `shko_NodeJSPlugin` package and its assembly.
- It exported an **unmanaged backup**, exported a managed copy, deleted the unmanaged solution **record** (the components stay), and imported the managed copy. Dataverse refuses a managed import over an unmanaged solution with the same name, which is why the record had to go first. Result: the package and assembly became managed, with a single `TestNode` layer.

### 11. "Try updating only the metadata, without the assembly or package"

The maintainer asked whether the binaries could be left out. The agent added a `includeBinaries` build option and ran the experiment series against `TestNode`. Each step was checked through the component's value and its layers.

| Version | Experiment | Outcome |
| --- | --- | --- |
| 1.0.0.0 | Metadata only, identity link left out | Imported (2 KB zip). The link did **not** change, because a missing element means "unchanged". |
| 1.0.1.0 | Metadata only, link to another identity (new-version path) | Link changed. The new layer carries only `managedidentityid`, and the package and assembly were untouched. |
| 1.0.2.0 | Link back to the original | Restored; the layer no longer differs from the base. |
| 1.0.3.0 | Metadata only, empty `<managedidentityid />` | Link removed. |
| 1.0.4.0, then uninstall | Link to another identity, then uninstall the experimental solution | The layer disappeared and the link fell back to the `TestNode` value. |

This changed the product. Plugin components are now **metadata only by default**, with an opt-in to ship the `.nupkg`/`.dll`, and clearing a link writes an explicit empty element. The environment was left as the maintainer asked: `TestNode` managed, no experimental solution, and the original link in place.

An honest limit: the real-UI association path could not run on `shko_NodeJSPlugin`, because the package is unsigned and the tool only associates signed components. The same plan, build and import code ran end to end against the live environment through the bundled service. The real UI was exercised through review and import, including the error display.

### 12. Storybook and documentation

- The mock Dataverse API learned the experimental flow. Its `deploySolution` **really unzips** the generated solution (zip.js) and applies the managed identities and package links to the mock data, so a story can import twice and see the new-version path.
- New stories cover a full in-app flow (menu toggle → edit a locked managed identity → review → import → reloaded record), a new version, and six review dialog states for the docs page: new, new version, conflict, Microsoft publisher, metadata only, and import failure.
- Wrote a Storybook docs page, an Introduction section, a README section, a technical document with the verified platform rules, and updates to the mocking guide.
- Verification discipline:
  - It noticed that the repo's vitest config never collects plain `*.test.ts` files and ran the new unit tests with a scratch config, without changing the project setup unasked.
  - It caught a README line-ending regression: README is the only LF file in a CRLF repo.

## Credits summary for the post

Done by the AI agent (Claude Code, Claude Opus 5.5), with the maintainer steering:

- **Research:** read the repo and its PPTB skill. Drove PPTB through the Electron remote-debugging port with a self-written Playwright harness. Exported real solutions to learn the format. Ran the managed-layer experiment the maintainer asked for. Found the assembly XML in a community blog post when the environment could not provide it.
- **Engineering:** wrote the service, dialog, switches, menu toggle, and publisher picker, plus fixes for two existing bugs. Validated every step against the live environment and cleaned up after each experiment.
- **Platform findings:** Microsoft publishers need Microsoft-signed solutions (0x80097602). Credential source 3 is Microsoft-only. A missing lookup element means "unchanged" and an empty one means "clear". Metadata-only package updates work. Uninstalling reverts to the owning layer. Failed imports roll back completely.
- **Testing and docs:** a zip-aware mock, 8 new stories, 15 new unit tests, a Storybook docs page, README and technical docs, and these notes.

Where the maintainer steered:

- Limiting the feature to managed items.
- Letting the user pick or create a publisher.
- Converting their own solution so a non-Microsoft test was possible.
- Trying metadata-only updates.
- Closing the app at a point where the agent stopped and waited, rather than relaunching on its own.

Takeaways for "how AI can help you develop PPTB tools":

1. Give the agent the real host. The Electron debug flag turns PPTB into a test harness, so the agent can run `dataverseAPI` exactly as the tool does.
2. Let it learn from the platform instead of guessing. Export, diff, and layer inspection answered most design questions.
3. Keep a human in the loop for anything irreversible. The agent asked before experimenting on a third-party product, and the maintainer's answers turned into better features.
4. Insist on evidence: a screenshot after every UI step, and a test suite that passes.

### 13. Screenshots and the published post

- Repeated the process in PPTB for the blog screenshots:
  - the experimental menu toggle and the switch in the details dialog
  - the real review dialog of a Microsoft-owned identity, read-only and never imported, which shows both platform rules
  - a fresh metadata-only import of `TestNodeExperimental`, so the tool's Solution layers tab shows it on top of `TestNode`. It was uninstalled afterwards and the original state verified.
- Took Storybook screenshots for the states the environment could not show: the new patch version and metadata only.
- The screenshots caught three more UI issues, all fixed: outdated copy in the review dialog ("using the publisher of the solution that owns them"), long component names spilling into the next column, and the "Experimental" badge squeezed by long titles.
- Wrote the post in the sibling repository `xrm.al`: `src/blog-posts/PptbToolDevelopmentAI.tsx`, with assets in `src/blog-posts/assets/PptbToolDevelopmentAI/`, registered in `src/blog/summaries.ts` and `src/blog/content.ts`. Screenshots were optimized with sharp (73–140 KB). The page was checked in `next dev`: all images and code blocks render with no console errors.
- Fact check while writing: "Publishing Storybook to Chromatic" on xrm.al was written by Asllan Makaj, so the post links to it without claiming it.
