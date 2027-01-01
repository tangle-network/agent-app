import type { InsightCardProps } from '../../web-react'

const usd = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export const spendToday = {
  title: 'Spend today',
  value: 41.2,
  unit: 'USD',
  format: (value: number) => usd.format(value),
  previous: 33.8,
  polarity: 'lower-is-better',
  series: [18, 22, 21, 26, 30, 29, 33.8, 36, 41.2],
  description: 'Sandbox spend across all workspaces since 00:00 UTC; vs. same time yesterday.',
  action: { label: 'Open spend report', onClick: () => console.log('open spend report') },
} satisfies InsightCardProps

export const missionsLanded = {
  title: 'Missions landed',
  value: 128,
  unit: 'runs',
  previous: 104,
  polarity: 'higher-is-better',
  series: [61, 74, 70, 88, 95, 104, 112, 121, 128],
  description: 'Completed runs in the last 24 hours; vs. prior 24 hours.',
} satisfies InsightCardProps

// This grouping disambiguates the metric in a mixed deck.
export const passRateWithGap = {
  eyebrow: 'Release evals',
  title: 'Pass rate',
  value: 94.6,
  unit: '%',
  previous: 91.2,
  polarity: 'higher-is-better',
  series: [88.1, 89.4, Number.NaN, 90.2, 91.2, 93.0, 94.6],
  description: 'Release suite vs. prior release; one lane did not report.',
} satisfies InsightCardProps
