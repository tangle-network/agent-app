import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@tangle-network/ui/primitives'
import type { SidebarLayoutProps } from '@tangle-network/sandbox-ui/dashboard'
import { Monitor, Moon, Sun } from 'lucide-react'
import type { ReactNode } from 'react'

const modes = { dark: Moon, light: Sun, system: Monitor }
const defaultModes = ['dark', 'light', 'system'] as const

export function WorkspaceAccountMenu({ appearance, children }: {
  appearance?: SidebarLayoutProps['appearance']
  children?: ReactNode
}) {
  return <>
    <span hidden data-workspace-account-menu="" />
    {children}
    {appearance && <div className="workspace-theme-options">
      <span>Theme</span>
      <DropdownMenuRadioGroup aria-label="Theme" value={appearance.value}
        onValueChange={value => {
          const mode = defaultModes.find(mode => mode === value)
          if (mode) appearance.onChange(mode)
        }}>
        {(appearance.modes ?? defaultModes).map(mode => {
          const Icon = modes[mode]
          return <DropdownMenuRadioItem key={mode} value={mode} aria-label={mode} title={mode}
            onSelect={event => event.preventDefault()}>
            <Icon aria-hidden="true" size={16} />
          </DropdownMenuRadioItem>
        })}
      </DropdownMenuRadioGroup>
    </div>}
  </>
}
