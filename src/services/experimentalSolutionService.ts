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

/*
 * Experimental: applies a change by importing a small managed solution instead of writing to
 * Dataverse directly. Environments that block unmanaged customizations reject direct updates, but
 * still accept managed solutions. The solution is named after the solution that owns the changed
 * component, uses that solution's publisher, and contains only the changed artifacts.
 *
 * The file layout mirrors what Dataverse itself exports (verified against ExportSolution output):
 * - managed identities live in customizations.xml under <managedidentities>
 * - plugin packages live in pluginpackages/<uniquename>/pluginpackage.xml next to the .nupkg
 * - standalone plugin assemblies live in customizations.xml under <SolutionPluginAssemblies>
 * Exports carry the full effective record, so the solution carries the full record with the
 * change applied; Dataverse works out the layer delta when it imports it.
 */

import { TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import {
  type ManagedIdentityInput,
  getPluginAssemblyContent,
  getPluginPackageContent,
  listComponentLayers,
} from "./pluginPackageService";

export const EXPERIMENTAL_SOLUTION_SUFFIX = "Experimental";
export const MAX_SOLUTION_UNIQUE_NAME_LENGTH = 65;
const PLUGIN_ASSEMBLY_COMPONENT_TYPE = 91;
const SYSTEM_SOLUTION_NAMES = new Set(["active", "basic", "default"]);

export type ExperimentalArtifactKind = "managedidentity" | "pluginpackage" | "pluginassembly";

export interface ExperimentalArtifact {
  kind: ExperimentalArtifactKind;
  id: string;
  /** Display name used in the review dialog and the event log. */
  name: string;
  /** Managed identities only: the changed fields, or every field when `isNew` is set. */
  identityChanges?: Partial<ManagedIdentityInput>;
  /** Managed identities only: the record does not exist yet and is created by the import. */
  isNew?: boolean;
  /** Plugin components only: the new managed identity link; `undefined` keeps the current one. */
  managedIdentityId?: string | null;
  /** Plugin components only: display name of the new managed identity, for the review dialog. */
  managedIdentityName?: string;
}

export interface ExperimentalDeploymentRequest {
  /** Dialog title, for example "Update managed identity". */
  title: string;
  /** The component whose managed solutions provide the name and the default publisher. */
  hostComponent: {
    kind: ExperimentalArtifactKind;
    id: string;
    name: string;
    isManaged: boolean;
    /** Locked components only accept layers from the publisher that owns them. */
    isCustomizable: boolean;
  };
  artifacts: ExperimentalArtifact[];
}

export interface SolutionPublisher {
  /** Empty for a publisher that does not exist yet; the import creates it. */
  id: string;
  uniqueName: string;
  friendlyName: string;
  description: string;
  customizationPrefix: string;
  customizationOptionValuePrefix: number | null;
}

export interface HostSolution {
  id: string;
  uniqueName: string;
  friendlyName: string;
  version: string;
  isManaged: boolean;
  publisher: SolutionPublisher;
}

export interface ExistingExperimentalSolution {
  id: string;
  uniqueName: string;
  version: string;
  isManaged: boolean;
  publisherUniqueName: string;
  /** Object ids of the managed identities, plugin packages and plugin assemblies it contains. */
  componentIds: string[];
}

export type ExperimentalPlanStatus = "new" | "new-version" | "conflict";

export interface ExperimentalSolutionPlan {
  uniqueName: string;
  friendlyName: string;
  version: string;
  host: HostSolution;
  /** Publisher of the experimental solution; `null` until one is chosen. */
  publisher: SolutionPublisher | null;
  status: ExperimentalPlanStatus;
  existing: ExistingExperimentalSolution | null;
  /** Why the plan cannot be imported; set when the status is "conflict". */
  conflictReason: string | null;
}

export interface ExperimentalComponentTypes {
  managedidentity: number;
  pluginpackage: number;
  pluginassembly: number;
}

export interface ExperimentalImportProgress {
  phase: "building" | "importing" | "completed";
  /** Import progress in percent, when Dataverse reports it. */
  progress: number | null;
}

export interface ExperimentalImportResult {
  importJobId: string;
  succeeded: boolean;
  /** Error texts reported by Dataverse for the solution or for single components. */
  errors: string[];
}

export interface BuiltExperimentalSolution {
  fileName: string;
  content: Uint8Array;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

/** ManagedProperty columns come back as `{ Value, CanBeChanged }`; assume customizable when absent. */
function asManagedProperty(value: unknown): boolean {
  if (typeof value === "object" && value !== null) {
    return (value as Record<string, unknown>).Value !== false;
  }

  return value !== false;
}

function escapeODataString(value: string): string {
  return value.replace(/'/g, "''");
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Dataverse writes GUID values of managed identities in braces. */
function bracedGuid(value: string): string {
  return `{${value.replace(/[{}]/g, "").toLowerCase()}}`;
}

export function getExperimentalSolutionName(hostUniqueName: string): string {
  const base = hostUniqueName.slice(
    0,
    MAX_SOLUTION_UNIQUE_NAME_LENGTH - EXPERIMENTAL_SOLUTION_SUFFIX.length,
  );
  return `${base}${EXPERIMENTAL_SOLUTION_SUFFIX}`;
}

/** Returns an error message, or `null` when Dataverse accepts the name. */
export function validateSolutionUniqueName(uniqueName: string): string | null {
  if (!uniqueName) {
    return "Enter a solution unique name.";
  }

  if (uniqueName.length > MAX_SOLUTION_UNIQUE_NAME_LENGTH) {
    return `The solution unique name cannot be longer than ${MAX_SOLUTION_UNIQUE_NAME_LENGTH} characters.`;
  }

  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(uniqueName)) {
    return "The solution unique name can contain only letters, digits and underscores, and cannot start with a digit.";
  }

  return null;
}

/** Bumps the patch (third) part of a Dataverse version and clears the revision. */
export function bumpPatchVersion(version: string): string {
  const parts = version
    .split(".")
    .map((part) => Number.parseInt(part, 10))
    .map((part) => (Number.isFinite(part) && part >= 0 ? part : 0));

  while (parts.length < 3) {
    parts.push(0);
  }

  parts[2] += 1;

  if (parts.length > 3) {
    parts[3] = 0;
  }

  return parts.join(".");
}

export function describeArtifactChange(artifact: ExperimentalArtifact): string {
  if (artifact.kind === "managedidentity") {
    if (artifact.isNew) {
      return "Create this managed identity";
    }

    const fields = Object.keys(artifact.identityChanges ?? {});
    return fields.length > 0
      ? `Update ${fields.map((field) => identityFieldLabels[field as keyof ManagedIdentityInput]).join(", ")}`
      : "Convert to managed without changes";
  }

  if (artifact.managedIdentityId === undefined) {
    return "Convert to managed without changes";
  }

  return artifact.managedIdentityId
    ? `Associate managed identity ${artifact.managedIdentityName ?? artifact.managedIdentityId}`
    : "Remove the managed identity association";
}

const identityFieldLabels: Record<keyof ManagedIdentityInput, string> = {
  name: "name",
  applicationId: "application ID",
  tenantId: "tenant ID",
  credentialSource: "credential source",
  subjectScope: "subject scope",
  version: "FIC subject version",
};

export const EXPERIMENTAL_COMPONENT_DEFINITIONS_QUERY =
  "solutioncomponentdefinitions?$select=primaryentityname,solutioncomponenttype" +
  "&$filter=primaryentityname eq 'managedidentity' or primaryentityname eq 'pluginpackage'";

export async function getExperimentalComponentTypes(
  dataverseAPI: DataverseAPI.API,
): Promise<ExperimentalComponentTypes> {
  const result = await dataverseAPI.queryData(EXPERIMENTAL_COMPONENT_DEFINITIONS_QUERY);
  const types = new Map<string, number>();

  for (const record of result.value) {
    const entityName = asString(record.primaryentityname);
    const componentType = asNumber(record.solutioncomponenttype);

    if (entityName && componentType !== null) {
      types.set(entityName, componentType);
    }
  }

  const managedidentity = types.get("managedidentity");
  const pluginpackage = types.get("pluginpackage");

  if (managedidentity === undefined || pluginpackage === undefined) {
    throw new Error("Dataverse did not return solution component types for managed identities and plugin packages.");
  }

  return { managedidentity, pluginpackage, pluginassembly: PLUGIN_ASSEMBLY_COMPONENT_TYPE };
}

const PUBLISHER_SELECT =
  "publisherid($select=publisherid,uniquename,friendlyname,description,customizationprefix,customizationoptionvalueprefix)";

export function createHostSolutionsQuery(componentId: string, componentType: number): string {
  return "solutioncomponents?$select=objectid" +
    `&$filter=objectid eq ${componentId} and componenttype eq ${componentType}` +
    `&$expand=solutionid($select=solutionid,uniquename,friendlyname,version,ismanaged;$expand=${PUBLISHER_SELECT})`;
}

export function createExistingSolutionQuery(uniqueName: string): string {
  return "solutions?$select=solutionid,uniquename,version,ismanaged" +
    `&$filter=uniquename eq '${escapeODataString(uniqueName)}'` +
    "&$expand=publisherid($select=uniquename)";
}

export function createSolutionContentsQuery(solutionId: string): string {
  return `solutioncomponents?$select=objectid,componenttype&$filter=_solutionid_value eq ${solutionId}`;
}

function mapPublisher(value: unknown): SolutionPublisher | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const id = asString(record.publisherid);
  const uniqueName = asString(record.uniquename);

  if (!id || !uniqueName) {
    return null;
  }

  return {
    id,
    uniqueName,
    friendlyName: asString(record.friendlyname) ?? uniqueName,
    description: asString(record.description) ?? "",
    customizationPrefix: asString(record.customizationprefix) ?? "",
    customizationOptionValuePrefix: asNumber(record.customizationoptionvalueprefix),
  };
}

/**
 * Managed solutions that contain the component and can lend it their name and publisher. Only
 * managed components qualify: the import adds a managed layer on top of the owning solution's.
 * The owning (base layer) solution comes first.
 */
export async function listHostSolutions(
  dataverseAPI: DataverseAPI.API,
  componentTypes: ExperimentalComponentTypes,
  hostComponent: ExperimentalDeploymentRequest["hostComponent"],
): Promise<HostSolution[]> {
  const result = await dataverseAPI.queryData(
    createHostSolutionsQuery(hostComponent.id, componentTypes[hostComponent.kind]),
  );
  const solutions = new Map<string, HostSolution>();

  for (const record of result.value) {
    const solution = record.solutionid as Record<string, unknown> | null | undefined;

    if (!solution) {
      continue;
    }

    const id = asString(solution.solutionid);
    const uniqueName = asString(solution.uniquename);
    const publisher = mapPublisher(solution.publisherid);

    if (
      !id ||
      !uniqueName ||
      !publisher ||
      solution.ismanaged !== true ||
      SYSTEM_SOLUTION_NAMES.has(uniqueName.toLowerCase()) ||
      uniqueName.endsWith(EXPERIMENTAL_SOLUTION_SUFFIX)
    ) {
      continue;
    }

    solutions.set(id, {
      id,
      uniqueName,
      friendlyName: asString(solution.friendlyname) ?? uniqueName,
      version: asString(solution.version) ?? "",
      isManaged: solution.ismanaged === true,
      publisher,
    });
  }

  // The base layer is the solution that owns the component, so it is the natural default.
  const layerOrders = new Map<string, number>();

  try {
    for (const layer of await listComponentLayers(dataverseAPI, hostComponent.kind, hostComponent.id)) {
      if (layer.order !== null) {
        layerOrders.set(layer.solutionName.toLowerCase(), layer.order);
      }
    }
  } catch {
    // Layers only refine the order; the candidates are still valid without them.
  }

  const layerOrder = (solution: HostSolution) =>
    layerOrders.get(solution.uniqueName.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;

  return [...solutions.values()].sort((left, right) =>
    layerOrder(left) - layerOrder(right) || left.uniqueName.localeCompare(right.uniqueName));
}

export async function findExistingSolution(
  dataverseAPI: DataverseAPI.API,
  componentTypes: ExperimentalComponentTypes,
  uniqueName: string,
): Promise<ExistingExperimentalSolution | null> {
  const result = await dataverseAPI.queryData(createExistingSolutionQuery(uniqueName));
  const record = result.value[0];

  if (!record) {
    return null;
  }

  const id = asString(record.solutionid);

  if (!id) {
    throw new Error(`Dataverse returned the solution ${uniqueName} without solutionid.`);
  }

  const contents = await dataverseAPI.queryData(createSolutionContentsQuery(id));
  const artifactTypes = new Set(Object.values(componentTypes));
  const componentIds = contents.value
    .filter((component) => artifactTypes.has(asNumber(component.componenttype) ?? -1))
    .map((component) => asString(component.objectid))
    .filter((objectId): objectId is string => objectId !== null)
    .map((objectId) => objectId.toLowerCase());

  return {
    id,
    uniqueName: asString(record.uniquename) ?? uniqueName,
    version: asString(record.version) ?? "1.0.0.0",
    isManaged: record.ismanaged === true,
    publisherUniqueName: asString((record.publisherid as Record<string, unknown> | null)?.uniquename) ?? "",
    componentIds: [...new Set(componentIds)],
  };
}

/** Dataverse rejects unsigned solutions of Microsoft publishers ("Cab file required", 0x80097602). */
export function isReservedPublisher(publisherUniqueName: string): boolean {
  return /^microsoft/i.test(publisherUniqueName);
}

/** Returns an error message, or `null` when the publisher can own the experimental solution. */
export function validatePublisher(publisher: SolutionPublisher): string | null {
  if (isReservedPublisher(publisher.uniqueName)) {
    return `${publisher.uniqueName} is a Microsoft publisher. Dataverse only imports its solutions when Microsoft signed them, so select or create another publisher.`;
  }

  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(publisher.uniqueName)) {
    return "The publisher unique name can contain only letters, digits and underscores, and cannot start with a digit.";
  }

  if (!publisher.friendlyName.trim()) {
    return "Enter the publisher display name.";
  }

  if (!/^[A-Za-z][A-Za-z0-9]{1,7}$/.test(publisher.customizationPrefix) || /^mscrm/i.test(publisher.customizationPrefix)) {
    return "The publisher prefix must be 2 to 8 letters or digits, start with a letter, and not start with mscrm.";
  }

  const optionValuePrefix = publisher.customizationOptionValuePrefix;

  if (optionValuePrefix === null || !Number.isInteger(optionValuePrefix) || optionValuePrefix < 10000 || optionValuePrefix > 99999) {
    return "The publisher option value prefix must be a number from 10000 to 99999.";
  }

  return null;
}

/** A random option value prefix in the range Dataverse accepts for new publishers. */
export function suggestOptionValuePrefix(): number {
  return 10000 + Math.floor(Math.random() * 90000);
}

export const PUBLISHERS_QUERY =
  "publishers?$select=publisherid,uniquename,friendlyname,description,customizationprefix,customizationoptionvalueprefix&$orderby=friendlyname";

/** Publishers that can own an experimental solution; Microsoft publishers are left out. */
export async function listPublishers(dataverseAPI: DataverseAPI.API): Promise<SolutionPublisher[]> {
  const result = await dataverseAPI.queryData(PUBLISHERS_QUERY);

  return result.value
    .map(mapPublisher)
    .filter((publisher): publisher is SolutionPublisher =>
      publisher !== null && !isReservedPublisher(publisher.uniqueName));
}

/** Pure decision between a new solution, a new patch version of the existing one, or a conflict. */
export function decidePlan(
  host: HostSolution,
  publisher: SolutionPublisher | null,
  uniqueName: string,
  artifacts: ExperimentalArtifact[],
  existing: ExistingExperimentalSolution | null,
  /** A platform rule the artifacts break, found by `findPlatformConflict`. */
  platformConflict: string | null = null,
): ExperimentalSolutionPlan {
  const friendlyName = `${host.friendlyName} (${EXPERIMENTAL_SOLUTION_SUFFIX})`;
  const plan = (
    status: ExperimentalPlanStatus,
    version: string,
    conflictReason: string | null = null,
  ): ExperimentalSolutionPlan => ({
    uniqueName,
    friendlyName,
    version,
    host,
    publisher,
    status,
    existing,
    conflictReason,
  });
  const nameError = validateSolutionUniqueName(uniqueName);

  if (nameError) {
    return plan("conflict", "1.0.0.0", nameError);
  }

  if (!publisher) {
    return plan("conflict", "1.0.0.0", "Select the publisher of the experimental solution.");
  }

  const publisherError = validatePublisher(publisher);

  if (publisherError) {
    return plan("conflict", "1.0.0.0", publisherError);
  }

  if (platformConflict) {
    return plan("conflict", "1.0.0.0", platformConflict);
  }

  if (!existing) {
    return plan("new", "1.0.0.0");
  }

  if (!existing.isManaged) {
    return plan(
      "conflict",
      existing.version,
      `An unmanaged solution named ${existing.uniqueName} already exists. Choose another unique name.`,
    );
  }

  if (existing.publisherUniqueName.toLowerCase() !== publisher.uniqueName.toLowerCase()) {
    return plan(
      "conflict",
      existing.version,
      `${existing.uniqueName} belongs to publisher ${existing.publisherUniqueName}, not ${publisher.uniqueName}. Select that publisher or choose another unique name.`,
    );
  }

  const artifactIds = new Set(artifacts.map((artifact) => artifact.id.toLowerCase()));
  const sameContent =
    existing.componentIds.length === artifactIds.size &&
    existing.componentIds.every((componentId) => artifactIds.has(componentId));

  if (!sameContent) {
    return plan(
      "conflict",
      existing.version,
      `${existing.uniqueName} ${existing.version} already exists with different components. A new version would change what it contains, so choose another unique name.`,
    );
  }

  return plan("new-version", bumpPatchVersion(existing.version));
}

export async function planExperimentalSolution(
  dataverseAPI: DataverseAPI.API,
  componentTypes: ExperimentalComponentTypes,
  host: HostSolution,
  publisher: SolutionPublisher | null,
  uniqueName: string,
  artifacts: ExperimentalArtifact[],
): Promise<ExperimentalSolutionPlan> {
  const [existing, platformConflict] = await Promise.all([
    validateSolutionUniqueName(uniqueName)
      ? null
      : findExistingSolution(dataverseAPI, componentTypes, uniqueName),
    findPlatformConflict(dataverseAPI, artifacts),
  ]);

  return decidePlan(host, publisher, uniqueName, artifacts, existing, platformConflict);
}

/** Credential source 3 marks identities that only Microsoft managed solutions may ship. */
export const MICROSOFT_CREDENTIAL_SOURCE = 3;

/**
 * Rules Dataverse enforces on import that no publisher choice can satisfy. Found in a real
 * environment: "CredentialSource = 3 is only allowed for Microsoft managed solutions".
 */
export async function findPlatformConflict(
  dataverseAPI: DataverseAPI.API,
  artifacts: ExperimentalArtifact[],
): Promise<string | null> {
  for (const artifact of artifacts) {
    if (artifact.kind !== "managedidentity") {
      continue;
    }

    let credentialSource = artifact.identityChanges?.credentialSource ?? null;

    if (credentialSource === null && !artifact.isNew) {
      const record = await dataverseAPI.retrieve("managedidentity", artifact.id, ["credentialsource"]);
      credentialSource = asNumber(record.credentialsource);
    }

    if (credentialSource === MICROSOFT_CREDENTIAL_SOURCE) {
      return `${artifact.name} uses credential source ${MICROSOFT_CREDENTIAL_SOURCE}, which Dataverse only accepts from Microsoft managed solutions, so it cannot be changed this way.`;
    }
  }

  return null;
}

const IDENTITY_COLUMNS = [
  "name",
  "applicationid",
  "tenantid",
  "credentialsource",
  "subjectscope",
  "version",
  "identitytype",
  "statecode",
  "statuscode",
  "iscustomizable",
];

const PACKAGE_COLUMNS = [
  "uniquename",
  "name",
  "version",
  "package_name",
  "statecode",
  "statuscode",
  "iscustomizable",
  "_managedidentityid_value",
];

const ASSEMBLY_COLUMNS = [
  "name",
  "version",
  "culture",
  "publickeytoken",
  "isolationmode",
  "sourcetype",
  "introducedversion",
  "iscustomizable",
  "_managedidentityid_value",
];

export function createPluginTypesQuery(pluginAssemblyId: string): string {
  return "plugintypes?$select=plugintypeid,typename,name,friendlyname,description,workflowactivitygroupname" +
    `&$filter=_pluginassemblyid_value eq ${pluginAssemblyId}&$orderby=typename`;
}

interface IdentityState {
  name: string | null;
  applicationId: string;
  tenantId: string | null;
  credentialSource: number;
  subjectScope: number;
  version: number;
  identityType: number;
  stateCode: number;
  statusCode: number;
  isCustomizable: boolean;
}

function element(name: string, value: string | number | null, indent: string): string {
  return value === null || value === ""
    ? ""
    : `${indent}<${name}>${escapeXml(String(value))}</${name}>\n`;
}

export function buildManagedIdentityXml(id: string, state: IdentityState): string {
  const indent = "      ";
  return `    <managedidentity managedidentityid="${escapeXml(id.toLowerCase())}">\n` +
    element("applicationid", bracedGuid(state.applicationId), indent) +
    element("credentialsource", state.credentialSource, indent) +
    element("identitytype", state.identityType, indent) +
    element("iscustomizable", state.isCustomizable ? 1 : 0, indent) +
    element("name", state.name, indent) +
    element("statecode", state.stateCode, indent) +
    element("statuscode", state.statusCode, indent) +
    element("subjectscope", state.subjectScope, indent) +
    element("tenantid", state.tenantId ? bracedGuid(state.tenantId) : null, indent) +
    element("version", state.version, indent) +
    "    </managedidentity>\n";
}

function applyIdentityChanges(state: IdentityState, changes: Partial<ManagedIdentityInput>): IdentityState {
  return {
    ...state,
    name: changes.name !== undefined ? changes.name.trim() || null : state.name,
    applicationId: changes.applicationId !== undefined ? changes.applicationId.trim() : state.applicationId,
    tenantId: changes.tenantId !== undefined ? changes.tenantId.trim() || null : state.tenantId,
    credentialSource: changes.credentialSource ?? state.credentialSource,
    subjectScope: changes.subjectScope ?? state.subjectScope,
    version: changes.version ?? state.version,
  };
}

async function readIdentityState(
  dataverseAPI: DataverseAPI.API,
  artifact: ExperimentalArtifact,
): Promise<IdentityState> {
  if (artifact.isNew) {
    const input = artifact.identityChanges ?? {};

    if (!input.applicationId) {
      throw new Error(`The new managed identity ${artifact.name} has no application ID.`);
    }

    return applyIdentityChanges({
      name: null,
      applicationId: input.applicationId,
      tenantId: null,
      credentialSource: 2,
      subjectScope: 1,
      version: 2,
      identityType: 0,
      stateCode: 0,
      statusCode: 1,
      isCustomizable: true,
    }, input);
  }

  const record = await dataverseAPI.retrieve("managedidentity", artifact.id, IDENTITY_COLUMNS);
  const applicationId = asString(record.applicationid);

  if (!applicationId) {
    throw new Error(`Managed identity ${artifact.name} has no application ID.`);
  }

  return applyIdentityChanges({
    name: asString(record.name),
    applicationId,
    tenantId: asString(record.tenantid),
    credentialSource: asNumber(record.credentialsource) ?? 2,
    subjectScope: asNumber(record.subjectscope) ?? 1,
    version: asNumber(record.version) ?? 2,
    identityType: asNumber(record.identitytype) ?? 0,
    stateCode: asNumber(record.statecode) ?? 0,
    statusCode: asNumber(record.statuscode) ?? 1,
    isCustomizable: asManagedProperty(record.iscustomizable),
  }, artifact.identityChanges ?? {});
}

function resolveManagedIdentityId(artifact: ExperimentalArtifact, currentId: string | null): string | null {
  return artifact.managedIdentityId === undefined ? currentId : artifact.managedIdentityId;
}

export function buildPluginPackageXml(packageState: {
  uniqueName: string;
  name: string;
  version: string;
  /** `null` leaves the package content out, so only the metadata is updated. */
  fileName: string | null;
  stateCode: number;
  statusCode: number;
  isCustomizable: boolean;
  managedIdentityId: string | null;
}): string {
  const indent = "  ";
  // Leaving the element out means "unchanged" on import, so an empty one clears the link.
  const identity = packageState.managedIdentityId
    ? `${indent}<managedidentityid>\n${indent}  <managedidentityid>${escapeXml(packageState.managedIdentityId.toLowerCase())}</managedidentityid>\n${indent}</managedidentityid>\n`
    : `${indent}<managedidentityid />\n`;

  return `<pluginpackage uniquename="${escapeXml(packageState.uniqueName)}">\n` +
    element("exportkeyversion", 1, indent) +
    element("iscustomizable", packageState.isCustomizable ? 1 : 0, indent) +
    identity +
    element("name", packageState.name, indent) +
    (packageState.fileName
      ? `${indent}<package mimetype="application/octet-stream">${escapeXml(packageState.fileName)}</package>\n`
      : "") +
    element("statecode", packageState.stateCode, indent) +
    element("statuscode", packageState.statusCode, indent) +
    element("version", packageState.version, indent) +
    "</pluginpackage>\n";
}

export interface PluginTypeState {
  id: string;
  typeName: string;
  name: string;
  friendlyName: string | null;
  description: string | null;
  workflowActivityGroupName: string | null;
}

export function getAssemblyFullName(assembly: {
  name: string;
  version: string;
  culture: string | null;
  publicKeyToken: string | null;
}): string {
  return `${assembly.name}, Version=${assembly.version}, Culture=${assembly.culture || "neutral"}, PublicKeyToken=${assembly.publicKeyToken || "null"}`;
}

export function getAssemblyFilePath(assemblyId: string, assemblyName: string): string {
  const folder = `${assemblyName.replace(/[^A-Za-z0-9]/g, "")}-${assemblyId.toUpperCase()}`;
  return `PluginAssemblies/${folder}/${assemblyName}.dll`;
}

export function buildPluginAssemblyXml(assembly: {
  id: string;
  fullName: string;
  isolationMode: number;
  sourceType: number;
  introducedVersion: string;
  managedIdentityId: string | null;
  /** `null` leaves the assembly content out, so only the metadata is updated. */
  filePath: string | null;
  pluginTypes: PluginTypeState[];
}): string {
  const indent = "      ";
  const typeIndent = "          ";
  const pluginTypes = assembly.pluginTypes
    .map((pluginType) =>
      `        <PluginType AssemblyQualifiedName="${escapeXml(`${pluginType.typeName}, ${assembly.fullName}`)}" PluginTypeId="${escapeXml(pluginType.id.toLowerCase())}" Name="${escapeXml(pluginType.name)}">\n` +
      element("FriendlyName", pluginType.friendlyName, typeIndent) +
      element("Description", pluginType.description, typeIndent) +
      element("WorkflowActivityGroupName", pluginType.workflowActivityGroupName, typeIndent) +
      "        </PluginType>\n")
    .join("");

  return `    <PluginAssembly FullName="${escapeXml(assembly.fullName)}" PluginAssemblyId="${escapeXml(assembly.id.toLowerCase())}" CustomizationLevel="1">\n` +
    element("IsolationMode", assembly.isolationMode, indent) +
    element("SourceType", assembly.sourceType, indent) +
    element("IntroducedVersion", assembly.introducedVersion, indent) +
    element("ManagedIdentityId", assembly.managedIdentityId?.toLowerCase() ?? null, indent) +
    element("FileName", assembly.filePath ? `/${assembly.filePath}` : null, indent) +
    `${indent}<PluginTypes>\n${pluginTypes}${indent}</PluginTypes>\n` +
    "    </PluginAssembly>\n";
}

export function buildCustomizationsXml(parts: {
  organizationVersion: string;
  pluginAssembliesXml: string[];
  managedIdentitiesXml: string[];
}): string {
  const assemblies = parts.pluginAssembliesXml.length > 0
    ? `  <SolutionPluginAssemblies>\n${parts.pluginAssembliesXml.join("")}  </SolutionPluginAssemblies>\n`
    : "";
  const identities = parts.managedIdentitiesXml.length > 0
    ? `  <managedidentities>\n${parts.managedIdentitiesXml.join("")}  </managedidentities>\n`
    : "";

  return `<ImportExportXml xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" OrganizationVersion="${escapeXml(parts.organizationVersion)}" OrganizationSchemaType="Standard">\n` +
    "  <Entities></Entities>\n" +
    "  <Roles></Roles>\n" +
    "  <Workflows></Workflows>\n" +
    "  <FieldSecurityProfiles></FieldSecurityProfiles>\n" +
    "  <Templates />\n" +
    "  <EntityMaps />\n" +
    "  <EntityRelationships />\n" +
    "  <OrganizationSettings />\n" +
    "  <optionsets />\n" +
    "  <CustomControls />\n" +
    assemblies +
    "  <EntityDataProviders />\n" +
    identities +
    "  <Languages>\n    <Language>1033</Language>\n  </Languages>\n" +
    "</ImportExportXml>\n";
}

const NIL_ADDRESS_FIELDS = [
  "City",
  "County",
  "Country",
  "Fax",
  "FreightTermsCode",
  "ImportSequenceNumber",
  "Latitude",
  "Line1",
  "Line2",
  "Line3",
  "Longitude",
  "Name",
  "PostalCode",
  "PostOfficeBox",
  "PrimaryContactName",
];

const NIL_ADDRESS_TRAILING_FIELDS = [
  "StateOrProvince",
  "Telephone1",
  "Telephone2",
  "Telephone3",
  "TimeZoneRuleVersionNumber",
  "UPSZone",
  "UTCOffset",
  "UTCConversionTimeZoneCode",
];

function buildEmptyAddress(addressNumber: number): string {
  const indent = "          ";
  const nil = (field: string) => `${indent}<${field} xsi:nil="true"></${field}>\n`;
  return "        <Address>\n" +
    `${indent}<AddressNumber>${addressNumber}</AddressNumber>\n` +
    `${indent}<AddressTypeCode>1</AddressTypeCode>\n` +
    NIL_ADDRESS_FIELDS.map(nil).join("") +
    `${indent}<ShippingMethodCode>1</ShippingMethodCode>\n` +
    NIL_ADDRESS_TRAILING_FIELDS.map(nil).join("") +
    "        </Address>\n";
}

export function buildSolutionXml(parts: {
  organizationVersion: string;
  uniqueName: string;
  friendlyName: string;
  version: string;
  publisher: SolutionPublisher;
  rootComponents: Array<{ type: number; id: string; schemaName: string }>;
}): string {
  const { publisher } = parts;
  const rootComponents = parts.rootComponents
    .map((component) =>
      `      <RootComponent type="${component.type}" id="${escapeXml(bracedGuid(component.id))}" schemaName="${escapeXml(component.schemaName)}" behavior="0" />\n`)
    .join("");
  const description = publisher.description || publisher.friendlyName;

  return `<ImportExportXml version="${escapeXml(parts.organizationVersion)}" SolutionPackageVersion="9.2" languagecode="1033" generatedBy="CrmLive" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" OrganizationVersion="${escapeXml(parts.organizationVersion)}" OrganizationSchemaType="Standard">\n` +
    "  <SolutionManifest>\n" +
    `    <UniqueName>${escapeXml(parts.uniqueName)}</UniqueName>\n` +
    "    <LocalizedNames>\n" +
    `      <LocalizedName description="${escapeXml(parts.friendlyName)}" languagecode="1033" />\n` +
    "    </LocalizedNames>\n" +
    "    <Descriptions>\n" +
    "      <Description description=\"Created by the Managed Identity Wizard experimental managed solution deployment.\" languagecode=\"1033\" />\n" +
    "    </Descriptions>\n" +
    `    <Version>${escapeXml(parts.version)}</Version>\n` +
    "    <Managed>1</Managed>\n" +
    "    <Publisher>\n" +
    `      <UniqueName>${escapeXml(publisher.uniqueName)}</UniqueName>\n` +
    "      <LocalizedNames>\n" +
    `        <LocalizedName description="${escapeXml(publisher.friendlyName)}" languagecode="1033" />\n` +
    "      </LocalizedNames>\n" +
    "      <Descriptions>\n" +
    `        <Description description="${escapeXml(description)}" languagecode="1033" />\n` +
    "      </Descriptions>\n" +
    "      <EMailAddress xsi:nil=\"true\"></EMailAddress>\n" +
    "      <SupportingWebsiteUrl xsi:nil=\"true\"></SupportingWebsiteUrl>\n" +
    `      <CustomizationPrefix>${escapeXml(publisher.customizationPrefix)}</CustomizationPrefix>\n` +
    `      <CustomizationOptionValuePrefix>${publisher.customizationOptionValuePrefix ?? ""}</CustomizationOptionValuePrefix>\n` +
    "      <Addresses>\n" +
    buildEmptyAddress(1) +
    buildEmptyAddress(2) +
    "      </Addresses>\n" +
    "    </Publisher>\n" +
    (rootComponents ? `    <RootComponents>\n${rootComponents}    </RootComponents>\n` : "    <RootComponents />\n") +
    "    <MissingDependencies />\n" +
    "  </SolutionManifest>\n" +
    "</ImportExportXml>\n";
}

export function buildContentTypesXml(): string {
  return "<?xml version=\"1.0\" encoding=\"utf-8\"?>" +
    "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">" +
    "<Default Extension=\"xml\" ContentType=\"application/octet-stream\" />" +
    "<Default Extension=\"nupkg\" ContentType=\"application/octet-stream\" />" +
    "<Default Extension=\"dll\" ContentType=\"application/octet-stream\" />" +
    "</Types>";
}

async function getOrganizationVersion(dataverseAPI: DataverseAPI.API): Promise<string> {
  try {
    const response = await dataverseAPI.execute({
      operationName: "RetrieveVersion",
      operationType: "function",
    });
    return asString(response.Version) ?? "9.2.0.0";
  } catch {
    return "9.2.0.0";
  }
}

interface SolutionFile {
  path: string;
  content: string | Uint8Array;
}

async function buildPluginPackageFiles(
  dataverseAPI: DataverseAPI.API,
  artifact: ExperimentalArtifact,
  includeBinaries: boolean,
): Promise<SolutionFile[]> {
  const record = await dataverseAPI.retrieve("pluginpackage", artifact.id, PACKAGE_COLUMNS);
  const uniqueName = asString(record.uniquename);

  if (!uniqueName) {
    throw new Error(`Plugin package ${artifact.name} has no unique name.`);
  }

  const fileName = asString(record.package_name) ?? `${uniqueName}.nupkg`;
  const folder = `pluginpackages/${uniqueName}`;
  const files: SolutionFile[] = [
    {
      path: `${folder}/pluginpackage.xml`,
      content: buildPluginPackageXml({
        uniqueName,
        name: asString(record.name) ?? uniqueName,
        version: asString(record.version) ?? "1.0.0",
        fileName: includeBinaries ? fileName : null,
        stateCode: asNumber(record.statecode) ?? 0,
        statusCode: asNumber(record.statuscode) ?? 1,
        isCustomizable: asManagedProperty(record.iscustomizable),
        managedIdentityId: resolveManagedIdentityId(artifact, asString(record._managedidentityid_value)),
      }),
    },
  ];

  if (includeBinaries) {
    files.push({
      path: `${folder}/package/${fileName}`,
      content: await getPluginPackageContent(dataverseAPI, artifact.id),
    });
  }

  return files;
}

async function buildPluginAssemblyParts(
  dataverseAPI: DataverseAPI.API,
  artifact: ExperimentalArtifact,
  includeBinaries: boolean,
): Promise<{ xml: string; file: SolutionFile | null; rootComponent: { type: number; id: string; schemaName: string } }> {
  const [record, typesResult, assemblyBytes] = await Promise.all([
    dataverseAPI.retrieve("pluginassembly", artifact.id, ASSEMBLY_COLUMNS),
    dataverseAPI.queryData(createPluginTypesQuery(artifact.id)),
    includeBinaries ? getPluginAssemblyContent(dataverseAPI, artifact.id) : Promise.resolve(null),
  ]);
  const name = asString(record.name) ?? artifact.name;
  const fullName = getAssemblyFullName({
    name,
    version: asString(record.version) ?? "1.0.0.0",
    culture: asString(record.culture),
    publicKeyToken: asString(record.publickeytoken),
  });
  const filePath = getAssemblyFilePath(artifact.id, name);
  const pluginTypes: PluginTypeState[] = typesResult.value.map((type) => ({
    id: asString(type.plugintypeid) ?? "",
    typeName: asString(type.typename) ?? "",
    name: asString(type.name) ?? asString(type.typename) ?? "",
    friendlyName: asString(type.friendlyname),
    description: asString(type.description),
    workflowActivityGroupName: asString(type.workflowactivitygroupname),
  }));

  return {
    xml: buildPluginAssemblyXml({
      id: artifact.id,
      fullName,
      isolationMode: asNumber(record.isolationmode) ?? 2,
      sourceType: asNumber(record.sourcetype) ?? 0,
      introducedVersion: asString(record.introducedversion) ?? "1.0",
      managedIdentityId: resolveManagedIdentityId(artifact, asString(record._managedidentityid_value)),
      filePath: assemblyBytes ? filePath : null,
      pluginTypes,
    }),
    file: assemblyBytes ? { path: filePath, content: assemblyBytes } : null,
    rootComponent: { type: PLUGIN_ASSEMBLY_COMPONENT_TYPE, id: artifact.id, schemaName: fullName },
  };
}

export interface BuildOptions {
  /**
   * Ships the .nupkg or .dll of plugin packages and assemblies. Without them only the metadata,
   * such as the managed identity link, is updated and the plugin code stays as it is.
   */
  includeBinaries?: boolean;
}

export async function buildExperimentalSolution(
  dataverseAPI: DataverseAPI.API,
  plan: ExperimentalSolutionPlan,
  artifacts: ExperimentalArtifact[],
  options: BuildOptions = {},
): Promise<BuiltExperimentalSolution> {
  const includeBinaries = options.includeBinaries ?? true;
  if (plan.status === "conflict" || !plan.publisher) {
    throw new Error(plan.conflictReason ?? "The experimental solution cannot be built.");
  }

  const publisher = plan.publisher;

  const organizationVersion = await getOrganizationVersion(dataverseAPI);
  const files: SolutionFile[] = [];
  const managedIdentitiesXml: string[] = [];
  const pluginAssembliesXml: string[] = [];
  const rootComponents: Array<{ type: number; id: string; schemaName: string }> = [];

  for (const artifact of artifacts) {
    switch (artifact.kind) {
      case "managedidentity":
        managedIdentitiesXml.push(
          buildManagedIdentityXml(artifact.id, await readIdentityState(dataverseAPI, artifact)),
        );
        break;
      case "pluginpackage":
        files.push(...await buildPluginPackageFiles(dataverseAPI, artifact, includeBinaries));
        break;
      case "pluginassembly": {
        const parts = await buildPluginAssemblyParts(dataverseAPI, artifact, includeBinaries);
        pluginAssembliesXml.push(parts.xml);

        if (parts.file) {
          files.push(parts.file);
        }

        rootComponents.push(parts.rootComponent);
        break;
      }
    }
  }

  files.unshift(
    { path: "[Content_Types].xml", content: buildContentTypesXml() },
    {
      path: "solution.xml",
      content: buildSolutionXml({
        organizationVersion,
        uniqueName: plan.uniqueName,
        friendlyName: plan.friendlyName,
        version: plan.version,
        publisher,
        rootComponents,
      }),
    },
    {
      path: "customizations.xml",
      content: buildCustomizationsXml({ organizationVersion, pluginAssembliesXml, managedIdentitiesXml }),
    },
  );

  const zipWriter = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });

  for (const file of files) {
    await zipWriter.add(
      file.path,
      typeof file.content === "string" ? new TextReader(file.content) : new Uint8ArrayReader(file.content),
    );
  }

  return {
    fileName: `${plan.uniqueName}_${plan.version.replace(/\./g, "_")}_managed.zip`,
    content: await zipWriter.close(),
  };
}

function toBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }

  return btoa(binary);
}

/** Collects the error texts of an import job's result XML; an empty list means it succeeded. */
export function parseImportJobErrors(data: string): string[] {
  const document = new DOMParser().parseFromString(data, "application/xml");
  const errors = [...document.querySelectorAll("result")]
    .filter((result) => result.getAttribute("result") === "failure")
    .map((result) => result.getAttribute("errortext")?.trim() || `Error code ${result.getAttribute("errorcode") ?? "unknown"}.`);

  return [...new Set(errors)];
}

function asImportJobData(value: unknown): string | null {
  return typeof value === "string" && value.trim().startsWith("<") ? value : null;
}

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function importExperimentalSolution(
  dataverseAPI: DataverseAPI.API,
  solution: BuiltExperimentalSolution,
  options: {
    overwriteUnmanagedCustomizations: boolean;
    onProgress?: (progress: ExperimentalImportProgress) => void;
    pollIntervalMs?: number;
    timeoutMs?: number;
  },
): Promise<ExperimentalImportResult> {
  const importJobId = crypto.randomUUID();
  const pollIntervalMs = options.pollIntervalMs ?? 2000;
  const deadline = Date.now() + (options.timeoutMs ?? 10 * 60 * 1000);
  let deployError: Error | null = null;

  options.onProgress?.({ phase: "importing", progress: 0 });

  try {
    await dataverseAPI.deploySolution(toBase64(solution.content), {
      importJobId,
      publishWorkflows: false,
      overwriteUnmanagedCustomizations: options.overwriteUnmanagedCustomizations,
    });
  } catch (error) {
    // A synchronous import reports failures here; the job record usually has the details.
    deployError = error as Error;
  }

  while (Date.now() < deadline) {
    let status: Record<string, unknown>;

    try {
      status = await dataverseAPI.getImportJobStatus(importJobId);
    } catch (statusError) {
      if (deployError) {
        return { importJobId, succeeded: false, errors: [deployError.message] };
      }

      throw statusError;
    }

    const progress = asNumber(status.progress);
    const data = asImportJobData(status.data);
    const completed = asString(status.completedon) !== null;
    options.onProgress?.({ phase: completed ? "completed" : "importing", progress });

    if (completed || deployError) {
      const errors = data ? parseImportJobErrors(data) : [];

      if (deployError && errors.length === 0) {
        errors.push(deployError.message);
      }

      return { importJobId, succeeded: errors.length === 0, errors };
    }

    await wait(pollIntervalMs);
  }

  return {
    importJobId,
    succeeded: false,
    errors: ["The import did not finish in time. Check the solution import history in the maker portal."],
  };
}
