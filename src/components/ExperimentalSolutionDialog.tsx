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

import {
  Badge,
  Button,
  Checkbox,
  Dropdown,
  Input,
  Label,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Option,
  ProgressBar,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
} from "@fluentui/react-components";
import { ArrowDownload24Regular, Beaker24Regular, Dismiss24Regular } from "@fluentui/react-icons";
import {
  type ExperimentalArtifactKind,
  type ExperimentalComponentTypes,
  type ExperimentalImportResult,
  type ExperimentalSolutionPlan,
  type HostSolution,
  type SolutionPublisher,
  buildExperimentalSolution,
  describeArtifactChange,
  getExperimentalComponentTypes,
  getExperimentalSolutionName,
  importExperimentalSolution,
  isReservedPublisher,
  listHostSolutions,
  listPublishers,
  planExperimentalSolution,
  suggestOptionValuePrefix,
} from "../services/experimentalSolutionService";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Buffer } from "buffer";
import DataverseAPIContext from "../context/DataverseAPIContext";
import EllipsisText from "./EllipsisText";
import type { ExperimentalSolutionDialogProps } from "../types/components/ExperimentalSolutionDialog";
import { LogsContext } from "../context/LogsContext";
import ToolboxAPIContext from "../context/ToolboxAPIContext";
import useStyles from "../styles/ExperimentalSolutionDialog";

type Phase = "loading" | "review" | "importing" | "succeeded" | "failed";

const artifactKindLabels: Record<ExperimentalArtifactKind, string> = {
  managedidentity: "Managed identity",
  pluginpackage: "Plugin package",
  pluginassembly: "Plugin assembly",
};

/** Dropdown value of the "New publisher" choice; real choices use the publisher id. */
const NEW_PUBLISHER = "__new__";

/** Waits for typing to settle before checking the environment for an existing solution. */
const PLAN_DEBOUNCE_MS = 400;

function describeHost(host: HostSolution): string {
  return `${host.uniqueName} ${host.version} (${host.publisher.friendlyName})`;
}

function describePublisher(publisher: SolutionPublisher, owner: SolutionPublisher | undefined): string {
  const ownerSuffix = owner && owner.uniqueName.toLowerCase() === publisher.uniqueName.toLowerCase()
    ? ", owning publisher"
    : "";
  return `${publisher.friendlyName} (${publisher.uniqueName}, prefix ${publisher.customizationPrefix || "-"}${ownerSuffix})`;
}

/** The owning publisher when Dataverse accepts it; otherwise the choice is left to the user. */
function defaultPublisherChoice(host: HostSolution): string {
  return isReservedPublisher(host.publisher.uniqueName) ? "" : host.publisher.id;
}

export function ExperimentalSolutionDialog({
  request,
  pollIntervalMs,
  onImported,
  onClose,
}: ExperimentalSolutionDialogProps) {
  const styles = useStyles();
  const dataverseAPI = useContext(DataverseAPIContext);
  const toolboxAPI = useContext(ToolboxAPIContext);
  const { addLog } = useContext(LogsContext);
  const [phase, setPhase] = useState<Phase>("loading");
  const [componentTypes, setComponentTypes] = useState<ExperimentalComponentTypes | null>(null);
  const [hosts, setHosts] = useState<HostSolution[]>([]);
  const [hostId, setHostId] = useState("");
  const [uniqueName, setUniqueName] = useState("");
  const [environmentPublishers, setEnvironmentPublishers] = useState<SolutionPublisher[]>([]);
  const [publisherChoice, setPublisherChoice] = useState("");
  const [newPublisher, setNewPublisher] = useState(() => ({
    uniqueName: "",
    friendlyName: "",
    customizationPrefix: "",
    customizationOptionValuePrefix: String(suggestOptionValuePrefix()),
  }));
  const [plan, setPlan] = useState<ExperimentalSolutionPlan | null>(null);
  const [isPlanning, setIsPlanning] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [overwriteUnmanaged, setOverwriteUnmanaged] = useState(false);
  // Verified on Dataverse: without the .nupkg the import still updates the package metadata,
  // such as the managed identity link, and leaves the registered plugin code alone.
  const [includeBinaries, setIncludeBinaries] = useState(false);
  const hasPluginComponents = request.artifacts.some((artifact) => artifact.kind !== "managedidentity");
  const [progress, setProgress] = useState<number | null>(null);
  const [importResult, setImportResult] = useState<ExperimentalImportResult | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const host = hosts.find((candidate) => candidate.id === hostId) ?? null;
  // The owning publisher is offered even when the environment list could not be read.
  const publishers = useMemo(() => {
    const byId = new Map<string, SolutionPublisher>();

    for (const candidate of [...hosts.map((hostSolution) => hostSolution.publisher), ...environmentPublishers]) {
      if (!isReservedPublisher(candidate.uniqueName)) {
        byId.set(candidate.id, candidate);
      }
    }

    return [...byId.values()].sort((left, right) => left.friendlyName.localeCompare(right.friendlyName));
  }, [hosts, environmentPublishers]);
  const selectedPublisher = useMemo<SolutionPublisher | null>(() => {
    if (publisherChoice !== NEW_PUBLISHER) {
      return publishers.find((candidate) => candidate.id === publisherChoice) ?? null;
    }

    const optionValuePrefix = Number.parseInt(newPublisher.customizationOptionValuePrefix, 10);
    return {
      id: "",
      uniqueName: newPublisher.uniqueName.trim(),
      friendlyName: newPublisher.friendlyName.trim(),
      description: newPublisher.friendlyName.trim(),
      customizationPrefix: newPublisher.customizationPrefix.trim(),
      customizationOptionValuePrefix: Number.isNaN(optionValuePrefix) ? null : optionValuePrefix,
    };
  }, [publisherChoice, publishers, newPublisher]);
  const newPublisherClash = publisherChoice === NEW_PUBLISHER && selectedPublisher
    ? publishers.find((candidate) => candidate.uniqueName.toLowerCase() === selectedPublisher.uniqueName.toLowerCase())
    : undefined;
  const usesOtherPublisher = host !== null && selectedPublisher !== null &&
    host.publisher.uniqueName.toLowerCase() !== selectedPublisher.uniqueName.toLowerCase();
  const isBusy = phase === "importing" || isDownloading;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isBusy) {
        onClose();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isBusy, onClose]);

  useEffect(() => {
    if (!dataverseAPI) {
      return;
    }

    let isCurrent = true;

    const loadHosts = async () => {
      try {
        const types = await getExperimentalComponentTypes(dataverseAPI);
        const [candidates, publisherRecords] = await Promise.all([
          listHostSolutions(dataverseAPI, types, request.hostComponent),
          // Only extends the choice beyond the owning publisher, so a failure is not fatal.
          listPublishers(dataverseAPI).catch(() => [] as SolutionPublisher[]),
        ]);

        if (!isCurrent) {
          return;
        }

        setComponentTypes(types);
        setHosts(candidates);
        setEnvironmentPublishers(publisherRecords);

        if (candidates.length === 0) {
          setLoadError(
            `No managed solution contains ${request.hostComponent.name}. The experimental deployment only applies to managed components, because it needs the name and publisher of the managed solution that owns them.`,
          );
          return;
        }

        setHostId(candidates[0].id);
        setUniqueName(getExperimentalSolutionName(candidates[0].uniqueName));
        setPublisherChoice(defaultPublisherChoice(candidates[0]));
        setPhase("review");
      } catch (error) {
        if (isCurrent) {
          setLoadError(`Unable to find the solutions that contain ${request.hostComponent.name}: ${(error as Error).message}`);
        }
      }
    };

    void loadHosts();
    return () => {
      isCurrent = false;
    };
  }, [dataverseAPI, request]);

  useEffect(() => {
    if (!dataverseAPI || !componentTypes || !host || phase !== "review") {
      return;
    }

    let isCurrent = true;
    setIsPlanning(true);

    const timer = setTimeout(() => {
      const publisher = newPublisherClash ? null : selectedPublisher;
      planExperimentalSolution(dataverseAPI, componentTypes, host, publisher, uniqueName.trim(), request.artifacts)
        .then((nextPlan) => {
          if (isCurrent) {
            setPlan(nextPlan);
            setLoadError(null);
          }
        })
        .catch((error: Error) => {
          if (isCurrent) {
            setPlan(null);
            setLoadError(`Unable to check for an existing ${uniqueName} solution: ${error.message}`);
          }
        })
        .finally(() => {
          if (isCurrent) {
            setIsPlanning(false);
          }
        });
    }, PLAN_DEBOUNCE_MS);

    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [dataverseAPI, componentTypes, host, selectedPublisher, newPublisherClash, uniqueName, request.artifacts, phase]);

  const canImport = plan !== null && plan.status !== "conflict" && !isPlanning && !isBusy;

  const download = useCallback(async () => {
    if (!dataverseAPI || !toolboxAPI || !plan) {
      return;
    }

    setIsDownloading(true);
    setDownloadError(null);

    try {
      const solution = await buildExperimentalSolution(dataverseAPI, plan, request.artifacts, { includeBinaries });
      const savedPath = await toolboxAPI.fileSystem.saveFile(
        solution.fileName,
        Buffer.from(solution.content),
        [{ name: "Solution", extensions: ["zip"] }],
      );
      addLog(
        savedPath
          ? `Saved the experimental solution ${plan.uniqueName} ${plan.version} to ${savedPath}.`
          : `Download of the experimental solution ${plan.uniqueName} cancelled.`,
        savedPath ? "success" : "info",
      );
    } catch (error) {
      const message = `Unable to build the experimental solution ${plan.uniqueName}: ${(error as Error).message}`;
      setDownloadError(message);
      addLog(message, "error");
    } finally {
      setIsDownloading(false);
    }
  }, [dataverseAPI, toolboxAPI, plan, request.artifacts, includeBinaries, addLog]);

  const runImport = useCallback(async () => {
    if (!dataverseAPI || !plan || plan.status === "conflict") {
      return;
    }

    setPhase("importing");
    setProgress(null);
    setImportResult(null);
    addLog(`Building the experimental solution ${plan.uniqueName} ${plan.version}.`, "info");

    try {
      const solution = await buildExperimentalSolution(dataverseAPI, plan, request.artifacts, { includeBinaries });
      addLog(`Importing ${plan.uniqueName} ${plan.version} as a managed solution.`, "info");
      const result = await importExperimentalSolution(dataverseAPI, solution, {
        overwriteUnmanagedCustomizations: overwriteUnmanaged,
        onProgress: (update) => setProgress(update.progress),
        pollIntervalMs,
      });
      setImportResult(result);

      if (result.succeeded) {
        setPhase("succeeded");
        addLog(`Imported the experimental solution ${plan.uniqueName} ${plan.version}.`, "success");
        onImported(plan);
      } else {
        setPhase("failed");
        addLog(`Importing ${plan.uniqueName} ${plan.version} failed: ${result.errors.join(" ")}`, "error");
      }
    } catch (error) {
      const message = (error as Error).message;
      setImportResult({ importJobId: "", succeeded: false, errors: [message] });
      setPhase("failed");
      addLog(`Importing ${plan.uniqueName} ${plan.version} failed: ${message}`, "error");
    }
  }, [dataverseAPI, plan, request.artifacts, includeBinaries, overwriteUnmanaged, pollIntervalMs, onImported, addLog]);

  const statusMessage = plan && !isPlanning && (
    plan.status === "conflict" ? (
      <MessageBar layout="multiline" intent="error">
        <MessageBarBody>
          <MessageBarTitle>The solution cannot be imported</MessageBarTitle>
          {plan.conflictReason}
        </MessageBarBody>
      </MessageBar>
    ) : plan.status === "new-version" ? (
      <MessageBar layout="multiline" intent="info">
        <MessageBarBody>
          <MessageBarTitle>New version of an existing solution</MessageBarTitle>
          {plan.uniqueName} {plan.existing?.version} already contains only these components. It will be updated to version {plan.version}.
        </MessageBarBody>
      </MessageBar>
    ) : (
      <MessageBar layout="multiline" intent="success">
        <MessageBarBody>
          <MessageBarTitle>New managed solution</MessageBarTitle>
          {plan.uniqueName} {plan.version} does not exist yet and will be imported as a new managed solution.
        </MessageBarBody>
      </MessageBar>
    )
  );

  // Rendered in place rather than in the menu root: the menu root is a low stacking context, and
  // this dialog must cover the details popups it is opened from.
  return (
    <div className={styles.overlay} role="presentation" onMouseDown={() => !isBusy && onClose()}>
      <section
        className={styles.popup}
        role="dialog"
        aria-modal="true"
        aria-labelledby="experimental-solution-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className={styles.header}>
          <div className={styles.titleGroup}>
            <Beaker24Regular />
            <Text id="experimental-solution-title" weight="semibold" size={400}>
              {request.title}
            </Text>
            <Badge className={styles.badge} appearance="tint" color="warning">Experimental</Badge>
          </div>
          <Button
            appearance="subtle"
            icon={<Dismiss24Regular />}
            aria-label="Close experimental managed solution deployment"
            onClick={onClose}
            disabled={isBusy}
          />
        </div>
        <div className={styles.body}>
          <MessageBar layout="multiline" intent="info">
            <MessageBarBody>
              The change is applied by importing a managed solution that contains only the changed
              components. By default it uses the publisher of the solution that owns them. Environments
              that block unmanaged customizations accept this import. Try it in a test environment first.
            </MessageBarBody>
          </MessageBar>
          {phase === "loading" && !loadError && (
            <Spinner size="tiny" label={`Finding the solutions that contain ${request.hostComponent.name}...`} />
          )}
          {loadError && (
            <MessageBar layout="multiline" intent="error">
              <MessageBarBody>{loadError}</MessageBarBody>
            </MessageBar>
          )}
          {hosts.length > 0 && (
            <div className={styles.fields}>
              <Label className={styles.label} htmlFor="experimental-solution-host">Owning solution</Label>
              <Dropdown
                id="experimental-solution-host"
                className={styles.control}
                value={host ? describeHost(host) : ""}
                selectedOptions={hostId ? [hostId] : []}
                disabled={isBusy || phase !== "review"}
                onOptionSelect={(_event, data) => {
                  const nextHost = hosts.find((candidate) => candidate.id === data.optionValue);

                  if (nextHost) {
                    setHostId(nextHost.id);
                    setUniqueName(getExperimentalSolutionName(nextHost.uniqueName));
                    setPublisherChoice(defaultPublisherChoice(nextHost));
                  }
                }}
              >
                {hosts.map((candidate) => (
                  <Option key={candidate.id} value={candidate.id}>{describeHost(candidate)}</Option>
                ))}
              </Dropdown>

              <Label className={styles.label} htmlFor="experimental-solution-name">Experimental solution</Label>
              <Input
                id="experimental-solution-name"
                className={styles.control}
                input={{ className: styles.monospace }}
                value={uniqueName}
                disabled={isBusy || phase !== "review"}
                onChange={(_event, data) => setUniqueName(data.value)}
                spellCheck={false}
              />

              <Text className={styles.label}>Version</Text>
              <Text className={styles.monospace}>{isPlanning || !plan ? "..." : plan.version}</Text>

              <Label className={styles.label} htmlFor="experimental-solution-publisher">Publisher</Label>
              <Dropdown
                id="experimental-solution-publisher"
                className={styles.control}
                placeholder="Select a publisher"
                value={
                  publisherChoice === NEW_PUBLISHER
                    ? "New publisher"
                    : selectedPublisher ? describePublisher(selectedPublisher, host?.publisher) : ""
                }
                selectedOptions={publisherChoice ? [publisherChoice] : []}
                disabled={isBusy || phase !== "review"}
                onOptionSelect={(_event, data) => setPublisherChoice(data.optionValue ?? "")}
              >
                {publishers.map((candidate) => (
                  <Option key={candidate.id} value={candidate.id}>
                    {describePublisher(candidate, host?.publisher)}
                  </Option>
                ))}
                <Option value={NEW_PUBLISHER}>New publisher</Option>
              </Dropdown>

              {publisherChoice === NEW_PUBLISHER && (
                <>
                  <Label className={styles.label} htmlFor="experimental-publisher-unique-name">Publisher unique name</Label>
                  <Input
                    id="experimental-publisher-unique-name"
                    className={styles.control}
                    value={newPublisher.uniqueName}
                    disabled={isBusy || phase !== "review"}
                    onChange={(_event, data) => setNewPublisher((current) => ({ ...current, uniqueName: data.value }))}
                    spellCheck={false}
                  />
                  <Label className={styles.label} htmlFor="experimental-publisher-display-name">Publisher display name</Label>
                  <Input
                    id="experimental-publisher-display-name"
                    className={styles.control}
                    value={newPublisher.friendlyName}
                    disabled={isBusy || phase !== "review"}
                    onChange={(_event, data) => setNewPublisher((current) => ({ ...current, friendlyName: data.value }))}
                  />
                  <Label className={styles.label} htmlFor="experimental-publisher-prefix">Prefix</Label>
                  <Input
                    id="experimental-publisher-prefix"
                    className={styles.control}
                    value={newPublisher.customizationPrefix}
                    disabled={isBusy || phase !== "review"}
                    onChange={(_event, data) => setNewPublisher((current) => ({ ...current, customizationPrefix: data.value }))}
                    spellCheck={false}
                  />
                  <Label className={styles.label} htmlFor="experimental-publisher-option-prefix">Choice value prefix</Label>
                  <Input
                    id="experimental-publisher-option-prefix"
                    className={styles.control}
                    value={newPublisher.customizationOptionValuePrefix}
                    disabled={isBusy || phase !== "review"}
                    onChange={(_event, data) => setNewPublisher((current) => ({ ...current, customizationOptionValuePrefix: data.value }))}
                    inputMode="numeric"
                  />
                </>
              )}
            </div>
          )}
          {host && isReservedPublisher(host.publisher.uniqueName) && phase === "review" && (
            <MessageBar layout="multiline" intent="warning">
              <MessageBarBody>
                <MessageBarTitle>The owning publisher cannot be used</MessageBarTitle>
                {host.uniqueName} belongs to the Microsoft publisher {host.publisher.uniqueName}. Dataverse
                only imports solutions of Microsoft publishers when Microsoft signed them, so select another
                publisher or create a new one.
              </MessageBarBody>
            </MessageBar>
          )}
          {newPublisherClash && (
            <MessageBar layout="multiline" intent="error">
              <MessageBarBody>
                A publisher named {newPublisherClash.uniqueName} already exists. Select it from the list instead.
              </MessageBarBody>
            </MessageBar>
          )}
          {publisherChoice === NEW_PUBLISHER && !newPublisherClash && phase === "review" && (
            <Text size={200} className={styles.muted}>
              The import creates the new publisher together with the solution.
            </Text>
          )}
          {usesOtherPublisher && phase === "review" && (
            <MessageBar layout="multiline" intent="warning">
              <MessageBarBody>
                <MessageBarTitle>Different publisher</MessageBarTitle>
                {request.hostComponent.isCustomizable
                  ? `The change becomes a managed layer of ${selectedPublisher?.uniqueName} on top of ${host?.uniqueName}. Updates of ${host?.uniqueName} stay below it.`
                  : `${request.hostComponent.name} does not allow customizations, so Dataverse only accepts changes from its own publisher ${host?.publisher.uniqueName}. The import is likely to fail.`}
              </MessageBarBody>
            </MessageBar>
          )}
          {isPlanning && phase === "review" && (
            <Spinner size="tiny" label="Checking the environment for an existing solution..." />
          )}
          {phase === "review" && statusMessage}
          <Text className={styles.sectionHeading}>Components in the solution</Text>
          <Table className={styles.componentTable} size="extra-small" aria-label="Components in the experimental solution">
            <TableHeader>
              <TableRow>
                <TableHeaderCell>Component</TableHeaderCell>
                <TableHeaderCell>Type</TableHeaderCell>
                <TableHeaderCell>Change</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {request.artifacts.map((artifact) => (
                <TableRow key={artifact.id}>
                  <TableCell><EllipsisText className={styles.value} value={artifact.name} /></TableCell>
                  <TableCell>{artifactKindLabels[artifact.kind]}</TableCell>
                  <TableCell><EllipsisText className={styles.value} value={describeArtifactChange(artifact)} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {hasPluginComponents && (
            <div className={styles.options}>
              <Checkbox
                checked={includeBinaries}
                disabled={isBusy || phase !== "review"}
                onChange={(_event, data) => setIncludeBinaries(data.checked === true)}
                label="Include the plugin package or assembly content"
              />
              <Text size={200} className={styles.muted}>
                Off by default: the solution then carries only the metadata, such as the managed identity
                link, and the registered plugin code is not touched. Turn it on to ship the .nupkg or .dll
                as well.
              </Text>
            </div>
          )}
          <div className={styles.options}>
            <Checkbox
              checked={overwriteUnmanaged}
              disabled={isBusy || phase !== "review"}
              onChange={(_event, data) => setOverwriteUnmanaged(data.checked === true)}
              label="Overwrite unmanaged customizations"
            />
            <Text size={200} className={styles.muted}>
              An unmanaged (Active) layer on top of these components still wins over the new managed
              layer for the values it changes. Overwrite it only when you are sure it is not needed.
            </Text>
          </div>
          {downloadError && (
            <MessageBar layout="multiline" intent="error">
              <MessageBarBody>{downloadError}</MessageBarBody>
            </MessageBar>
          )}
          {phase === "importing" && (
            <ProgressBar
              aria-label="Import progress"
              value={progress === null ? undefined : progress / 100}
              thickness="large"
            />
          )}
          {phase === "importing" && (
            <Text className={styles.muted}>
              Importing {plan?.uniqueName} {plan?.version}{progress === null ? "..." : ` (${Math.round(progress)}%)`}
            </Text>
          )}
          {phase === "succeeded" && plan && (
            <MessageBar layout="multiline" intent="success">
              <MessageBarBody>
                <MessageBarTitle>Imported</MessageBarTitle>
                {plan.uniqueName} {plan.version} was imported as a managed solution.
              </MessageBarBody>
            </MessageBar>
          )}
          {phase === "failed" && importResult && (
            <MessageBar layout="multiline" intent="error">
              <MessageBarBody>
                <MessageBarTitle>The import failed</MessageBarTitle>
                <ul className={styles.errorList}>
                  {importResult.errors.map((error) => <li key={error}>{error}</li>)}
                </ul>
              </MessageBarBody>
            </MessageBar>
          )}
        </div>
        <div className={styles.footer}>
          <Button
            appearance="subtle"
            icon={<ArrowDownload24Regular />}
            onClick={download}
            disabled={!canImport || !toolboxAPI || phase !== "review"}
          >
            Download solution
          </Button>
          <div className={styles.footerActions}>
            {phase === "failed" && (
              <Button appearance="secondary" onClick={() => setPhase("review")}>Back</Button>
            )}
            <Button appearance="secondary" onClick={onClose} disabled={isBusy}>
              {phase === "succeeded" ? "Close" : "Cancel"}
            </Button>
            {phase !== "succeeded" && (
              <Button
                appearance="primary"
                onClick={runImport}
                disabled={!canImport || phase !== "review"}
              >
                {plan?.status === "new-version" ? `Import version ${plan.version}` : "Import managed solution"}
              </Button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
