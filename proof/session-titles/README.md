# Long titles in the chat list

On the same screen, the date-only title takes two lines and the pinned title takes three. Setting `singleLineSessionTitles` makes each take one line. The date stays visible, the pinned row keeps its status and the full title opens in the workspace.

| Width and theme | Original | Updated, unchanged setting | Updated, enabled | Compact view | Opened chat |
| --- | --- | --- | --- | --- | --- |
| 390 light | [Before](original-light-390.png) | [Default](default-light-390.png) | [Single line](single-light-390.png) | Drawer | [Selected](selected-light-390.png) |
| 390 dark | [Before](original-dark-390.png) | [Default](default-dark-390.png) | [Single line](single-dark-390.png) | Drawer | [Selected](selected-dark-390.png) |
| 1440 light | [Before](original-light-1440.png) | [Default](default-light-1440.png) | [Single line](single-light-1440.png) | [Chats](flyout-light-1440.png) | [Selected](selected-light-1440.png) |
| 1440 dark | [Before](original-dark-1440.png) | [Default](default-dark-1440.png) | [Single line](single-dark-1440.png) | [Chats](flyout-dark-1440.png) | [Selected](selected-dark-1440.png) |

[Tap a chat at 390 px](select-390.webm) or [use the action menu and keyboard, then open the compact list at 1440 px](select-1440.webm).

## What was checked

The fictional Observatory workspace runs in Agent App Storybook on hosted Linux Chromium. It uses 390 × 844 with emulated touch and 1440 × 900 with mouse and keyboard. The original build used [the original runtime](https://github.com/tangle-network/agent-app/commit/9ada095cf955a4cbcd27194559cc4d11513caf08) and the same long-title story fixture. The candidate used [this source](https://github.com/tangle-network/agent-app/commit/a65496a8cf25e7bcd9b90d530f2f8cd082d8c62f) and `@tangle-network/ui@12.0.17`.

The [original measurements](original.json) and [candidate measurements](candidate.json) show that default titles still wrap. When enabled, each long title measured 20 px high and the date kept an 8 px gap. Both full names resolved as links. The status, navigation and All chats controls stayed available. These recordings cover the shared component with synthetic data.

The story uses the browser clock. The earlier capture shows `23h` and the later captures show `Sun` for the same previous-day fixture. Compare the two updated columns to isolate the display setting.
