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

import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { type FC, type ReactNode, useCallback, useEffect, useState } from 'react';
import App from '../src/App';
import { ConnectionContext } from '../src/context/ConnectionContext';
import DataverseAPIContext from '../src/context/DataverseAPIContext';
import LogsProvider from '../src/components/LogsProvider';
import MenuRootProvider from '../src/components/MenuRootProvider';
import ToolboxAPIContext from '../src/context/ToolboxAPIContext';
import {
  type DataverseMockOptions,
  MANAGED_IDENTITY_ID,
  MANAGED_IDENTITY_NAME,
  SIGNED_ASSEMBLY_NAME,
  SIGNED_PACKAGE_NAME,
  UNSIGNED_PACKAGE_NAME,
  createDataverseAPIMock,
} from './mocks/dataverseMock';
import { EXPERIMENTAL_SETTING_KEY } from '../src/components/PluginPackageInspector';
import { createToolboxAPIMock } from './mocks/toolboxMock';
import { storybookConnection } from './mocks/connection';

export const MockProviders: FC<{
  connection: ToolBoxAPI.Connection | null;
  localFileName?: string;
  /** Shapes the mocked environment, for example existing experimental solutions. */
  dataverseOptions?: DataverseMockOptions;
  /** Initial tool settings, such as the experimental feature switch. */
  settings?: Record<string, unknown>;
  children: ReactNode;
}> = ({
  connection,
  localFileName,
  dataverseOptions,
  settings,
  children,
}) => {
  const [toolboxAPI] = useState(() => createToolboxAPIMock(connection, { localFileName, settings }));
  const [dataverseAPI] = useState(() => createDataverseAPIMock(dataverseOptions));
  const [activeConnection, setActiveConnection] = useState<ToolBoxAPI.Connection | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refreshConnection = useCallback(async () => {
    setActiveConnection(await toolboxAPI.connections.getActiveConnection());
    setIsLoading(false);
  }, [toolboxAPI]);

  useEffect(() => {
    void refreshConnection();
  }, [refreshConnection]);

  return (
    <LogsProvider>
      <ToolboxAPIContext.Provider value={toolboxAPI}>
        <MenuRootProvider>
          <ConnectionContext.Provider
            value={{ connection: activeConnection, isLoading, refreshConnection }}
          >
            <DataverseAPIContext.Provider value={dataverseAPI}>
              {children}
            </DataverseAPIContext.Provider>
          </ConnectionContext.Provider>
        </MenuRootProvider>
      </ToolboxAPIContext.Provider>
    </LogsProvider>
  );
};

const meta = {
  component: App,
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story, context) => (
      <MockProviders
        connection={context.parameters.connection ?? null}
        dataverseOptions={context.parameters.dataverseMock}
        settings={context.parameters.settings}
      >
        <Story />
      </MockProviders>
    ),
  ],
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

const connected = { connection: storybookConnection };

const NEW_IDENTITY_NAME = 'Contoso.Plugins Identity';

/** Signed, unmanaged and customizable, with no managed identity yet. */
const ASSIGNABLE_PACKAGE_NAME = 'mock_Package_signed_unmanaged_customizable';

/** Stable starting point for the README visual-regression runner. */
export const Documentation: Story = {
  parameters: connected,
};

/** Offline mode: only the local file inspection command is available. */
export const Disconnected: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText(/This tool is currently offline/),
    ).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: 'Refresh packages' })).not.toBeInTheDocument();

    await userEvent.click(await canvas.findByRole('button', { name: 'Connection details' }));
    const dialog = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'));
    await expect(await dialog.findByText('No active connection')).toBeInTheDocument();
  },
};

export const Connected: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await expect(
      await canvas.findByRole('button', { name: `Inspect ${SIGNED_PACKAGE_NAME}` }),
    ).toBeInTheDocument();
    await expect(
      await canvas.findAllByText('ShkoOnline.StorageMI.Plugins Identity'),
    ).toHaveLength(2);
  },
};

export const SolutionFiltered: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await canvas.findByRole('button', { name: `Inspect ${SIGNED_PACKAGE_NAME}` });

    await userEvent.click(await canvas.findByRole('button', { name: 'More inspector actions' }));
    await userEvent.click(await canvas.findByRole('menuitem', { name: /^Solution:/ }));

    const dialog = within(await canvas.findByRole('dialog'));
    await userEvent.click(await dialog.findByRole('checkbox', { name: 'Select albx_TestSolution' }));
    await userEvent.click(await dialog.findByRole('button', { name: 'Select albx_TestSolution' }));

    await waitFor(() => expect(canvas.queryByRole('dialog')).not.toBeInTheDocument());
    await expect(await canvas.findByText('Plugin packages (3)')).toBeInTheDocument();
    await expect(await canvas.findByText('Plugin assemblies (0)')).toBeInTheDocument();
  },
};

export const InspectedPackage: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await userEvent.click(
      await canvas.findByRole('button', { name: `Inspect ${SIGNED_PACKAGE_NAME}` }),
    );

    await waitFor(
      async () =>
        expect(
          await canvas.findByRole('button', { name: 'View certificate details' }),
        ).toBeInTheDocument(),
      { timeout: 20000 },
    );
    await expect(await canvas.findByText('Subject identifier')).toBeInTheDocument();
  },
};

export const InspectedAssembly: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await userEvent.click(await canvas.findByRole('tab', { name: /^Plugin assemblies/ }));
    // Pasted rather than typed: every keystroke re-renders the full assembly table.
    await userEvent.click(await canvas.findByRole('textbox', { name: 'Filter component names' }));
    await userEvent.paste(SIGNED_ASSEMBLY_NAME);
    await userEvent.click(
      await canvas.findByRole('button', { name: `Inspect ${SIGNED_ASSEMBLY_NAME}` }),
    );

    await waitFor(
      async () =>
        expect(
          await canvas.findByRole('button', { name: 'View certificate details' }),
        ).toBeInTheDocument(),
      { timeout: 20000 },
    );
  },
};

export const UnsignedPackage: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await userEvent.click(
      await canvas.findByRole('button', { name: `Inspect ${UNSIGNED_PACKAGE_NAME}` }),
    );

    await expect(
      await canvas.findByText('This package does not contain a NuGet `.signature.p7s` entry.'),
    ).toBeInTheDocument();
  },
};

export const ManagedIdentityList: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await userEvent.click(await canvas.findByRole('tab', { name: /^Managed identities/ }));

    await expect(await canvas.findByRole('table', { name: 'Managed identities' })).toBeInTheDocument();
    await expect(await canvas.findAllByRole('button', { name: /^Edit / })).not.toHaveLength(0);
  },
};

export const CreatedManagedIdentity: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await canvas.findByRole('button', { name: `Inspect ${SIGNED_PACKAGE_NAME}` });
    await userEvent.click(await canvas.findByRole('button', { name: 'More inspector actions' }));
    await userEvent.click(await canvas.findByRole('menuitem', { name: 'New managed identity' }));

    const dialog = within(await canvas.findByRole('dialog', { name: 'New managed identity' }));
    await userEvent.click(await dialog.findByRole('textbox', { name: 'Name' }));
    await userEvent.paste(NEW_IDENTITY_NAME);
    await userEvent.click(await dialog.findByRole('textbox', { name: 'Application ID' }));
    await userEvent.paste('11112222333344445555666677778888');
    await userEvent.click(await dialog.findByRole('button', { name: 'Create managed identity' }));

    await waitFor(() => expect(canvas.queryByRole('dialog')).not.toBeInTheDocument());
    // The identities tab lists the identities in use, so the new one shows up in the event log.
    await expect(
      await canvas.findByText(`Created managed identity ${NEW_IDENTITY_NAME}.`),
    ).toBeInTheDocument();
  },
};

export const AssociatedComponentTabs: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await userEvent.click(await canvas.findByRole('tab', { name: /^Managed identities/ }));
    await userEvent.click(await canvas.findByRole('textbox', { name: 'Filter component names' }));
    await userEvent.paste('ShkoOnline');
    await userEvent.click((await canvas.findAllByRole('button', { name: /^View details for / }))[0]);

    const dialog = within(await canvas.findByRole('dialog', { name: 'Managed identity details' }));
    await userEvent.click(await dialog.findByRole('tab', { name: 'Plugin packages (2)' }));

    const list = within(await dialog.findByRole('table', { name: 'Associated plugin packages' }));
    await expect(await list.findByText(SIGNED_PACKAGE_NAME)).toBeInTheDocument();
  },
};

/** A managed identity that does not allow customizations can be viewed but not edited. */
export const LockedManagedIdentity: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await userEvent.click(await canvas.findByRole('tab', { name: /^Managed identities/ }));
    await userEvent.click(await canvas.findByRole('textbox', { name: 'Filter component names' }));
    await userEvent.paste(MANAGED_IDENTITY_NAME);
    await expect(
      await canvas.findByRole('button', { name: `Edit ${MANAGED_IDENTITY_NAME}` }),
    ).toBeDisabled();
    await userEvent.click(
      await canvas.findByRole('button', { name: `View details for ${MANAGED_IDENTITY_NAME}` }),
    );

    const dialog = within(await canvas.findByRole('dialog', { name: 'Managed identity details' }));
    await expect(
      await dialog.findByText('This managed identity does not allow customizations.'),
    ).toBeInTheDocument();
    await expect(await dialog.findByRole('textbox', { name: 'Name' })).toHaveAttribute('readonly');
    await expect(dialog.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  },
};

export const PluginPackageSolutionLayers: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await userEvent.click(
      await canvas.findByRole('button', { name: `View details for ${UNSIGNED_PACKAGE_NAME}` }),
    );

    const dialog = within(await canvas.findByRole('dialog', { name: 'Plugin package details' }));
    await userEvent.click(await dialog.findByRole('tab', { name: 'Solution layers' }));

    const layers = within(await dialog.findByRole('table', { name: 'Solution layers' }));
    await expect(await layers.findByText('Active')).toBeInTheDocument();
    await expect(await layers.findByText('Shko Online')).toBeInTheDocument();
  },
};

/** Only signed, customizable components can be assigned a managed identity, once inspected. */
export const AssociatedManagedIdentity: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await userEvent.click(await canvas.findByRole('textbox', { name: 'Filter component names' }));
    await userEvent.paste(ASSIGNABLE_PACKAGE_NAME);
    await userEvent.click(
      await canvas.findByRole('button', { name: `Inspect ${ASSIGNABLE_PACKAGE_NAME}` }),
    );

    const details = within(await canvas.findByRole('dialog', { name: 'Plugin package details' }));
    await userEvent.click(
      await details.findByRole('button', { name: 'Assign identity' }, { timeout: 20000 }),
    );

    const picker = within(
      await canvas.findByRole('dialog', { name: `Managed identity for ${ASSIGNABLE_PACKAGE_NAME}` }),
    );
    await userEvent.click(await picker.findByRole('textbox', { name: 'Filter managed identities' }));
    await userEvent.paste('dataflows');
    await userEvent.click(await picker.findByRole('checkbox', { name: 'Select dataflows' }));
    await userEvent.click(await picker.findByRole('button', { name: 'Associate dataflows' }));

    await waitFor(() =>
      expect(
        canvas.queryByRole('dialog', { name: `Managed identity for ${ASSIGNABLE_PACKAGE_NAME}` }),
      ).not.toBeInTheDocument(),
    );
    await expect(
      await canvas.findByText(`Associated dataflows with ${ASSIGNABLE_PACKAGE_NAME}.`),
    ).toBeInTheDocument();
  },
};


/**
 * Experimental: a locked, managed identity is edited and the change is imported as a managed
 * solution named after its owning solution, with the owning publisher.
 */
export const ExperimentalManagedIdentityUpdate: Story = {
  parameters: connected,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'More inspector actions' }));
    await userEvent.click(
      await canvas.findByRole('menuitemcheckbox', { name: /Experimental: managed solution deployment/ }),
    );

    await userEvent.click(await canvas.findByRole('tab', { name: /^Managed identities/ }));
    await userEvent.click(await canvas.findByRole('textbox', { name: 'Filter component names' }));
    await userEvent.paste(MANAGED_IDENTITY_NAME);
    await userEvent.click(
      await canvas.findByRole('button', { name: `View details for ${MANAGED_IDENTITY_NAME}` }),
    );

    const details = within(await canvas.findByRole('dialog', { name: 'Managed identity details' }));
    await userEvent.click(await details.findByRole('button', { name: 'Edit' }));
    // Locked components start with the switch on: only a managed solution can change them.
    await expect(
      await details.findByRole('switch', { name: /Deploy as managed solution/ }),
    ).toBeChecked();
    await userEvent.click(await details.findByRole('textbox', { name: 'Name' }));
    await userEvent.paste(' (experimental)');
    await userEvent.click(await details.findByRole('button', { name: 'Review managed solution' }));

    const review = within(
      await canvas.findByRole('dialog', { name: /^Update managed identity/ }),
    );
    await expect(await review.findByText('New managed solution')).toBeInTheDocument();
    await expect(await review.findByRole('textbox', { name: 'Experimental solution' })).toHaveValue(
      'shko_PluginsCoreExperimental',
    );
    await userEvent.click(await review.findByRole('button', { name: 'Import managed solution' }));
    await expect(await review.findByText('Imported', {}, { timeout: 10000 })).toBeInTheDocument();
    await userEvent.click(await review.findByRole('button', { name: 'Close' }));

    await expect(
      await canvas.findByText(`${MANAGED_IDENTITY_NAME} (experimental)`),
    ).toBeInTheDocument();
  },
};

/** Experimental: the solution already holds only this identity, so a new patch version is offered. */
export const ExperimentalNewVersion: Story = {
  parameters: {
    ...connected,
    settings: { [EXPERIMENTAL_SETTING_KEY]: true },
    dataverseMock: {
      experimentalSolutions: [
        {
          uniqueName: 'shko_PluginsCoreExperimental',
          version: '1.0.0.0',
          publisherUniqueName: 'ShkoOnline',
          componentIds: [MANAGED_IDENTITY_ID],
        },
      ],
    } satisfies DataverseMockOptions,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Refresh packages' }));
    await userEvent.click(await canvas.findByRole('tab', { name: /^Managed identities/ }));
    await userEvent.click(await canvas.findByRole('textbox', { name: 'Filter component names' }));
    await userEvent.paste(MANAGED_IDENTITY_NAME);
    await userEvent.click(
      await canvas.findByRole('button', { name: `View details for ${MANAGED_IDENTITY_NAME}` }),
    );

    const details = within(await canvas.findByRole('dialog', { name: 'Managed identity details' }));
    await userEvent.click(await details.findByRole('button', { name: 'Edit' }));
    await userEvent.click(await details.findByRole('textbox', { name: 'Name' }));
    await userEvent.paste(' v2');
    await userEvent.click(await details.findByRole('button', { name: 'Review managed solution' }));

    const review = within(
      await canvas.findByRole('dialog', { name: /^Update managed identity/ }),
    );
    await expect(await review.findByText('New version of an existing solution')).toBeInTheDocument();
    await expect(
      await review.findByRole('button', { name: 'Import version 1.0.1.0' }),
    ).toBeEnabled();
  },
};
