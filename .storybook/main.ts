import type { StorybookConfig } from '@storybook/react-vite'

const config: StorybookConfig = {
  // Proof only: just the stories the approval marks touch.
  stories: [
    '../src/stories/chat/ToolCallCard.stories.tsx',
    '../src/stories/hub-approvals/HubApprovals.stories.tsx',
    '../src/stories/chat-controls/RunDrillIn.stories.tsx',
    '../src/stories/chat-controls/MissionActivityLane.stories.tsx',
    '../src/stories/chat-controls/AgentActivityPanel.stories.tsx',
    '../src/stories/settings/SettingsPage.stories.tsx',
    '../src/stories/proof/ApprovalMarks.stories.tsx',
    '../src/stories/proof/Violet.stories.tsx',
  ],
  framework: {
    name: '@storybook/react-vite',
    options: {},
  },
}

export default config
