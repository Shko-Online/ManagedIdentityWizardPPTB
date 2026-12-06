# Experimental: managed solution deployment

Environments that block unmanaged customizations reject the Web API updates the wizard normally makes: associating a managed identity with a plugin package or assembly, and editing a managed identity. They still accept managed solutions. With the experimental feature on, the wizard applies these changes by building a small managed solution in memory and importing it.

The feature is off by default. Turn it on with **Experimental: managed solution deployment** in the inspector actions menu (the `...` button). The choice is stored in the tool settings under `experimental.managedSolutionDeployment`.

## What it does

1. **Only managed components.** The switch appears only when the component being changed is managed. The import adds a managed layer on top of the solution that owns the component. Unmanaged components keep using direct updates.
2. **Owning solution.** The wizard lists the managed solutions that contain the component. It preselects the base layer, which is the solution that owns the component, using the order from `msdyn_componentlayers`.
3. **Name.** The experimental solution is named after the owning solution with the suffix `Experimental`, for example `TestNode` → `TestNodeExperimental`. You can edit the name.
4. **Publisher.** The owning solution's publisher is used by default. You can select any other publisher in the environment, or define a new one: unique name, display name, prefix, and choice value prefix. The import creates a new publisher together with the solution, so no separate unmanaged write is needed.
5. **Contents.** The solution contains only the changed components, as full records with the change applied. Dataverse works out the layer delta on import.
6. **Versions.**
   - If no solution with that name exists, the wizard imports version `1.0.0.0`.
   - If a managed solution with that name and publisher exists and contains exactly the same components, the wizard offers a new version with only the patch number increased: `1.0.0.0` → `1.0.1.0`.
   - In every other case, it reports a conflict and asks for another name.
7. **Import.** The solution is imported with `dataverseAPI.deploySolution`, and the wizard polls `dataverseAPI.getImportJobStatus`. Errors reported by the import job are listed in the dialog and the event log.

Changes that can go through the experimental deployment:

| Change | Where | Components in the solution |
| --- | --- | --- |
| Edit a managed identity | Managed identity details or editor | The managed identity |
| Associate or remove a managed identity | Managed identity picker of a signed plugin package or assembly | The plugin package or assembly |
| Create a managed identity for a component | **New managed identity** in the picker | The new managed identity and the plugin package or assembly |

Creating a managed identity on its own is not offered, because there is no owning solution to take the name and publisher from.

### Metadata only by default

Plugin packages and assemblies are shipped **without** their `.nupkg` or `.dll` unless you select **Include the plugin package or assembly content**. In a real environment, a metadata-only plugin package import:

- updated the managed identity link and left the package version and its plugin assembly unchanged
- needs an explicit empty `<managedidentityid />` to remove a link. If the element is left out, the import keeps the current value.

Metadata-only plugin **assembly** updates follow the same pattern but have not been verified against a live environment yet.

## Platform rules found in a real environment

| Situation | What Dataverse does | What the wizard does |
| --- | --- | --- |
| Publisher is a Microsoft publisher (`microsoftdynamics`, `MicrosoftCorporation`, `microsoftfirstparty`, ...) | Fails with `0x80097602: Cab file required for importing solution ...`; only solutions signed by Microsoft are accepted | Excludes these publishers and asks for another one |
| Managed identity with credential source 3 | Import job fails with `CredentialSource = 3 is only allowed for Microsoft managed solutions` | Reports the conflict before importing |
| Component does not allow customizations and the publisher differs from the owner | Only the owning publisher may change it | Warns that the import is likely to fail |
| An unmanaged (Active) layer exists on top of the component | The Active layer still wins for the values it changes | Offers **Overwrite unmanaged customizations**, off by default |
| The import fails | Everything is rolled back, including a new publisher | Shows the import job errors; **Back** returns to the review |
| The experimental solution is uninstalled | Its layer is removed and the component returns to the owning solution's values | Not done by the wizard; use the maker portal |

A plugin assembly must already be signed in the environment before a managed identity can be attached to it. The wizard offers the association only for signed components.

## Solution format

The files mirror what Dataverse itself writes when it exports a solution:

```text
[Content_Types].xml
solution.xml                     <Managed>1</Managed>, publisher, RootComponents (plugin assemblies only)
customizations.xml               <managedidentities> and <SolutionPluginAssemblies>
pluginpackages/<uniquename>/pluginpackage.xml
pluginpackages/<uniquename>/package/<file>.nupkg       only with the package content
PluginAssemblies/<Name>-<ID>/<Name>.dll                only with the assembly content
```

A managed identity in `customizations.xml`:

```xml
<managedidentities>
  <managedidentity managedidentityid="2e6e54af-cea3-f111-b8db-00224899c4e3">
    <applicationid>{fc375ec3-cfa8-44b5-aee5-a6daf05c2a76}</applicationid>
    <credentialsource>2</credentialsource>
    <identitytype>0</identitytype>
    <iscustomizable>1</iscustomizable>
    <name>ShkoOnline.StorageMI.Plugins Identity</name>
    <statecode>0</statecode>
    <statuscode>1</statuscode>
    <subjectscope>1</subjectscope>
    <tenantid>{f33ee34b-2e08-40de-9f61-7e552fa379ac}</tenantid>
    <version>2</version>
  </managedidentity>
</managedidentities>
```

A plugin package:

```xml
<pluginpackage uniquename="shko_NodeJSPlugin">
  <exportkeyversion>1</exportkeyversion>
  <iscustomizable>1</iscustomizable>
  <managedidentityid>
    <managedidentityid>2e6e54af-cea3-f111-b8db-00224899c4e3</managedidentityid>
  </managedidentityid>
  <name>shko_NodeJSPlugin</name>
  <package mimetype="application/octet-stream">shko_NodeJSPlugin.nupkg</package>
  <statecode>0</statecode>
  <statuscode>1</statuscode>
  <version>1.0.1</version>
</pluginpackage>
```

A standalone plugin assembly links its identity with `<ManagedIdentityId>GUID</ManagedIdentityId>`, placed before `<FileName>` inside `<PluginAssembly>`. This element name comes from Tomas Pivny's post [ALM of managed identities for Dataverse plug-ins](https://www.tompivny.com/posts/alm-of-managed-identities-for-dataverse-plug-ins/), because the test environment had no standalone assembly that could be changed.

The code lives in `src/services/experimentalSolutionService.ts`. The review and import dialog is `src/components/ExperimentalSolutionDialog.tsx`.

## Verified scenarios

These ran against a Dev environment through Power Platform ToolBox, started with `--remote-debugging-port`:

| Scenario | Result |
| --- | --- |
| Convert the unmanaged `TestNode` solution to managed (export managed, delete the unmanaged solution record, import) | Plugin package and assembly became managed, with one `TestNode` layer |
| `TestNodeExperimental` 1.0.0.0, metadata only, omitting the identity link | Imported; the link was unchanged, which is why removal uses an empty element |
| 1.0.1.0, metadata only, associate another identity | Link changed; the new layer carries only `managedidentityid`; package and assembly untouched |
| 1.0.2.0, associate the original identity again | Link restored; the layer no longer differs from the base |
| 1.0.3.0, metadata only, `<managedidentityid />` | Link removed |
| Uninstall `TestNodeExperimental` | Layer removed; the link returned to the `TestNode` value |
| Identity owned by a Microsoft solution | Rejected by the publisher and credential-source rules above; nothing was left behind |
