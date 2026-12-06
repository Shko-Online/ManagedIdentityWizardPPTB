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

import type { ManagedIdentityRecord } from "../../services/pluginPackageService";
import type { SaveOptions } from "./ExperimentalSolutionDialog";

export interface ManagedIdentityPickerDialogProps {
  identities: ManagedIdentityRecord[];
  componentName: string;
  componentType: "assembly" | "package";
  componentIsCustomizable: boolean;
  isSigned: boolean;
  currentManagedIdentityId: string | null;
  tenantId: string;
  isSaving: boolean;
  /** Failure from the last association change, shown inside the dialog. */
  saveError: string | null;
  /** Shows the switch that routes the change through an experimental managed solution. */
  experimentalAvailable?: boolean;
  onApply: (managedIdentityId: string | null, options: SaveOptions) => void;
  /** The options carry the switch state over to the editor that creates the identity. */
  onCreateNew: (options: SaveOptions) => void;
  onClose: () => void;
}
