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

import { Switch, Tooltip } from "@fluentui/react-components";

type ExperimentalDeploySwitchProps = {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
};

/** Routes a dialog's save through an experimental managed solution import. */
export function ExperimentalDeploySwitch({ checked, disabled, onChange }: ExperimentalDeploySwitchProps) {
  return (
    <Tooltip
      relationship="description"
      content="Apply the change by importing a managed solution with only this change. Use it in environments that block unmanaged customizations."
    >
      <Switch
        checked={checked}
        disabled={disabled}
        label="Deploy as managed solution (experimental)"
        onChange={(_event, data) => onChange(data.checked)}
      />
    </Tooltip>
  );
}
