/*
   Copyright 2026 Shko Online LLC <sales@shko.online>

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
 */

import { describe, expect, it } from "vitest";
import {
  type HostSolution,
  type SolutionPublisher,
  buildManagedIdentityXml,
  buildPluginPackageXml,
  bumpPatchVersion,
  decidePlan,
  getExperimentalSolutionName,
  validatePublisher,
  validateSolutionUniqueName,
} from "./experimentalSolutionService";

const publisher: SolutionPublisher = {
  id: "4a268eca-94d9-f011-8543-6045bde046de",
  uniqueName: "ShkoOnline",
  friendlyName: "Shko Online",
  description: "Shko Online",
  customizationPrefix: "shko",
  customizationOptionValuePrefix: 34249,
};

const host: HostSolution = {
  id: "30cb0644-ba4e-f111-bec7-000d3aba4179",
  uniqueName: "TestNode",
  friendlyName: "Test Node",
  version: "1.0.0.0",
  isManaged: true,
  publisher,
};

const packageId = "47cb0644-ba4e-f111-bec7-000d3aba4179";
const artifacts = [{ kind: "pluginpackage" as const, id: packageId, name: "shko_NodeJSPlugin", managedIdentityId: null }];

describe("bumpPatchVersion", () => {
  it("bumps the third part and clears the revision", () => {
    expect(bumpPatchVersion("1.0.0.0")).toBe("1.0.1.0");
    expect(bumpPatchVersion("2.3.4.5")).toBe("2.3.5.0");
  });

  it("pads short versions", () => {
    expect(bumpPatchVersion("1.0")).toBe("1.0.1");
    expect(bumpPatchVersion("1.0.9")).toBe("1.0.10");
  });
});

describe("solution names", () => {
  it("adds the Experimental suffix within the 65 character limit", () => {
    expect(getExperimentalSolutionName("TestNode")).toBe("TestNodeExperimental");
    expect(getExperimentalSolutionName("x".repeat(80))).toHaveLength(65);
  });

  it("rejects names Dataverse does not accept", () => {
    expect(validateSolutionUniqueName("TestNodeExperimental")).toBeNull();
    expect(validateSolutionUniqueName("1Test")).not.toBeNull();
    expect(validateSolutionUniqueName("Test Node")).not.toBeNull();
  });
});

describe("validatePublisher", () => {
  it("accepts a regular publisher", () => {
    expect(validatePublisher(publisher)).toBeNull();
  });

  it("rejects Microsoft publishers, which need Microsoft signed solutions", () => {
    expect(validatePublisher({ ...publisher, uniqueName: "microsoftdynamics" })).toContain("Microsoft");
  });

  it("checks the prefixes of new publishers", () => {
    expect(validatePublisher({ ...publisher, customizationPrefix: "mscrmx" })).not.toBeNull();
    expect(validatePublisher({ ...publisher, customizationOptionValuePrefix: 9999 })).not.toBeNull();
  });
});

describe("decidePlan", () => {
  it("plans a new solution when none exists", () => {
    const plan = decidePlan(host, publisher, "TestNodeExperimental", artifacts, null);
    expect(plan.status).toBe("new");
    expect(plan.version).toBe("1.0.0.0");
  });

  it("plans a new patch version when the solution holds exactly these components", () => {
    const plan = decidePlan(host, publisher, "TestNodeExperimental", artifacts, {
      id: "existing",
      uniqueName: "TestNodeExperimental",
      version: "1.0.2.0",
      isManaged: true,
      publisherUniqueName: "shkoonline",
      componentIds: [packageId],
    });
    expect(plan.status).toBe("new-version");
    expect(plan.version).toBe("1.0.3.0");
  });

  it("reports a conflict for other components, another publisher or an unmanaged solution", () => {
    const existing = {
      id: "existing",
      uniqueName: "TestNodeExperimental",
      version: "1.0.0.0",
      isManaged: true,
      publisherUniqueName: "ShkoOnline",
      componentIds: [packageId],
    };
    expect(decidePlan(host, publisher, "TestNodeExperimental", artifacts, { ...existing, componentIds: ["other"] }).status).toBe("conflict");
    expect(decidePlan(host, publisher, "TestNodeExperimental", artifacts, { ...existing, publisherUniqueName: "Contoso" }).status).toBe("conflict");
    expect(decidePlan(host, publisher, "TestNodeExperimental", artifacts, { ...existing, isManaged: false }).status).toBe("conflict");
  });

  it("requires a publisher and respects platform conflicts", () => {
    expect(decidePlan(host, null, "TestNodeExperimental", artifacts, null).status).toBe("conflict");
    expect(
      decidePlan(host, publisher, "TestNodeExperimental", artifacts, null, "Credential source 3").conflictReason,
    ).toBe("Credential source 3");
  });
});

describe("XML builders", () => {
  it("writes managed identities the way Dataverse exports them", () => {
    const xml = buildManagedIdentityXml("2E6E54AF-CEA3-F111-B8DB-00224899C4E3", {
      name: "Storage & Identity",
      applicationId: "fc375ec3-cfa8-44b5-aee5-a6daf05c2a76",
      tenantId: null,
      credentialSource: 2,
      subjectScope: 1,
      version: 2,
      identityType: 0,
      stateCode: 0,
      statusCode: 1,
      isCustomizable: true,
    });
    expect(xml).toContain('managedidentityid="2e6e54af-cea3-f111-b8db-00224899c4e3"');
    expect(xml).toContain("<applicationid>{fc375ec3-cfa8-44b5-aee5-a6daf05c2a76}</applicationid>");
    expect(xml).toContain("<name>Storage &amp; Identity</name>");
    expect(xml).not.toContain("<tenantid>");
  });

  const packageState = {
    uniqueName: "shko_NodeJSPlugin",
    name: "shko_NodeJSPlugin",
    version: "1.0.1",
    fileName: "shko_NodeJSPlugin.nupkg",
    stateCode: 0,
    statusCode: 1,
    isCustomizable: true,
    managedIdentityId: "2e6e54af-cea3-f111-b8db-00224899c4e3",
  };

  it("links plugin packages to their managed identity", () => {
    const xml = buildPluginPackageXml(packageState);
    expect(xml).toContain("<managedidentityid>2e6e54af-cea3-f111-b8db-00224899c4e3</managedidentityid>");
    expect(xml).toContain('<package mimetype="application/octet-stream">shko_NodeJSPlugin.nupkg</package>');
  });

  it("clears the link with an empty element, because a missing one means unchanged", () => {
    expect(buildPluginPackageXml({ ...packageState, managedIdentityId: null })).toContain("<managedidentityid />");
  });

  it("leaves the package content out for metadata only updates", () => {
    expect(buildPluginPackageXml({ ...packageState, fileName: null })).not.toContain("<package ");
  });
});
