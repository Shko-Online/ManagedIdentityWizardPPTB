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

import { Button, FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { ExperimentalSolutionDialog } from '../src/components/ExperimentalSolutionDialog';
import type { ExperimentalDeploymentRequest } from '../src/services/experimentalSolutionService';
import { MockProviders } from './App.stories';
import {
  type DataverseMockOptions,
  MANAGED_IDENTITY_ID,
  MANAGED_IDENTITY_NAME,
  MANAGED_PACKAGE_ID,
} from './mocks/dataverseMock';
import { storybookConnection } from './mocks/connection';

const identityUpdate: ExperimentalDeploymentRequest = {
  title: `Update managed identity ${MANAGED_IDENTITY_NAME}`,
  hostComponent: {
    kind: 'managedidentity',
    id: MANAGED_IDENTITY_ID,
    name: MANAGED_IDENTITY_NAME,
    isManaged: true,
    isCustomizable: false,
  },
  artifacts: [
    {
      kind: 'managedidentity',
      id: MANAGED_IDENTITY_ID,
      name: MANAGED_IDENTITY_NAME,
      identityChanges: { name: `${MANAGED_IDENTITY_NAME} v2`, subjectScope: 1 },
    },
  ],
};

const packageAssociation: ExperimentalDeploymentRequest = {
  title: 'Associate dataflows with mock_Package_signed_managed_customizable',
  hostComponent: {
    kind: 'pluginpackage',
    id: MANAGED_PACKAGE_ID,
    name: 'mock_Package_signed_managed_customizable',
    isManaged: true,
    isCustomizable: false,
  },
  artifacts: [
    {
      kind: 'pluginpackage',
      id: MANAGED_PACKAGE_ID,
      name: 'mock_Package_signed_managed_customizable',
      managedIdentityId: '083b4917-8fcf-498a-a9dd-d006fc25a18f',
      managedIdentityName: 'dataflows',
    },
  ],
};

type DialogStoryArgs = {
  request: ExperimentalDeploymentRequest;
  dataverseOptions?: DataverseMockOptions;
};

/** Renders the dialog on its own, against the mocked environment, and lets it be reopened. */
function DialogStory({ request, dataverseOptions }: DialogStoryArgs) {
  const [isOpen, setIsOpen] = useState(true);

  return (
    // The dialog covers its container, so reserve room for it in the docs canvas.
    <div style={{ minHeight: '860px', position: 'relative', transform: 'translateZ(0)' }}>
      <MockProviders connection={storybookConnection} dataverseOptions={dataverseOptions}>
        {isOpen ? (
          <ExperimentalSolutionDialog
            request={request}
            pollIntervalMs={50}
            onImported={() => undefined}
            onClose={() => setIsOpen(false)}
          />
        ) : (
          <Button appearance="primary" onClick={() => setIsOpen(true)}>
            Open the experimental deployment again
          </Button>
        )}
      </MockProviders>
    </div>
  );
}

const meta = {
  title: 'Experimental/Managed solution deployment',
  component: DialogStory,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <FluentProvider theme={webLightTheme}>
        <Story />
      </FluentProvider>
    ),
  ],
} satisfies Meta<typeof DialogStory>;
export default meta;
type Story = StoryObj<typeof meta>;

/** No experimental solution exists yet: version 1.0.0.0 with the owning publisher. */
export const NewSolution: Story = {
  args: { request: identityUpdate },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('New managed solution')).toBeInTheDocument();
    await expect(await canvas.findByRole('textbox', { name: 'Experimental solution' })).toHaveValue(
      'shko_PluginsCoreExperimental',
    );
    await userEvent.click(await canvas.findByRole('button', { name: 'Import managed solution' }));
    await expect(await canvas.findByText('Imported')).toBeInTheDocument();
  },
};

/** The same solution already holds only this identity, so only the patch version goes up. */
export const NewVersion: Story = {
  args: {
    request: identityUpdate,
    dataverseOptions: {
      experimentalSolutions: [
        {
          uniqueName: 'shko_PluginsCoreExperimental',
          version: '1.0.2.0',
          publisherUniqueName: 'ShkoOnline',
          componentIds: [MANAGED_IDENTITY_ID],
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('New version of an existing solution')).toBeInTheDocument();
    await expect(await canvas.findByRole('button', { name: 'Import version 1.0.3.0' })).toBeEnabled();
  },
};

/** The name is taken by a solution with other components: pick another unique name. */
export const Conflict: Story = {
  args: {
    request: identityUpdate,
    dataverseOptions: {
      experimentalSolutions: [
        {
          uniqueName: 'shko_PluginsCoreExperimental',
          version: '1.0.0.0',
          publisherUniqueName: 'ShkoOnline',
          componentIds: ['11111111-2222-4333-8444-555555555555'],
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('The solution cannot be imported')).toBeInTheDocument();
    await expect(await canvas.findByRole('button', { name: 'Import managed solution' })).toBeDisabled();

    const nameInput = await canvas.findByRole('textbox', { name: 'Experimental solution' });
    await userEvent.clear(nameInput);
    await userEvent.paste('shko_PluginsCoreIdentityFix');
    await expect(await canvas.findByText('New managed solution')).toBeInTheDocument();
  },
};

/**
 * The owning solution belongs to a Microsoft publisher, which Dataverse only accepts when Microsoft
 * signed the solution, so another publisher must be chosen or created.
 */
export const MicrosoftPublisher: Story = {
  args: { request: identityUpdate, dataverseOptions: { hostPublisher: 'microsoft' } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('The owning publisher cannot be used')).toBeInTheDocument();
    await expect(await canvas.findByRole('button', { name: 'Import managed solution' })).toBeDisabled();

    await userEvent.click(await canvas.findByRole('combobox', { name: 'Publisher' }));
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole('option', { name: 'New publisher' }),
    );
    await userEvent.click(await canvas.findByRole('textbox', { name: 'Publisher unique name' }));
    await userEvent.paste('ContosoExperiments');
    await userEvent.click(await canvas.findByRole('textbox', { name: 'Publisher display name' }));
    await userEvent.paste('Contoso Experiments');
    await userEvent.click(await canvas.findByRole('textbox', { name: /^Prefix$/ }));
    await userEvent.paste('cntx');

    await expect(await canvas.findByText('Different publisher')).toBeInTheDocument();
    // The plan is checked again once typing settles.
    const importButton = await canvas.findByRole('button', { name: 'Import managed solution' });
    await waitFor(() => expect(importButton).toBeEnabled(), { timeout: 3000 });
  },
};

/** A plugin package update ships only its metadata unless the package content is included. */
export const PluginPackageMetadataOnly: Story = {
  args: { request: packageAssociation },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('New managed solution')).toBeInTheDocument();
    await expect(
      await canvas.findByRole('checkbox', { name: 'Include the plugin package or assembly content' }),
    ).not.toBeChecked();
    await expect(await canvas.findByText('Associate managed identity dataflows')).toBeInTheDocument();
  },
};

/** Dataverse rejects the import; its error texts are listed and the user can go back. */
export const ImportFailure: Story = {
  args: {
    request: identityUpdate,
    dataverseOptions: {
      importError: 'CredentialSource = 3 is only allowed for Microsoft managed solutions',
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText('New managed solution')).toBeInTheDocument();
    await userEvent.click(await canvas.findByRole('button', { name: 'Import managed solution' }));
    await expect(await canvas.findByText('The import failed')).toBeInTheDocument();
    await expect(
      await canvas.findByText('CredentialSource = 3 is only allowed for Microsoft managed solutions'),
    ).toBeInTheDocument();
    await expect(await canvas.findByRole('button', { name: 'Back' })).toBeEnabled();
  },
};
