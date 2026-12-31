import type { Meta, StoryObj } from '@storybook/react'

import { InsightCard } from '../../web-react'
import { missionsLanded, passRateWithGap, spendToday } from './insight-examples'

/**
 * The single card, one story per state the honesty rules produce: a real move
 * with its baseline, a move whose arrow and sentiment disagree (tone is the
 * caller's `polarity`, not the direction), a value with nothing to compare
 * against (no fabricated delta), a figure still being computed, and a figure
 * that is not a measurement at all.
 */

const meta: Meta<typeof InsightCard> = {
  title: 'Insights/InsightCard',
  component: InsightCard,
  decorators: [
    (Story, { parameters }) => (
      <div className={`max-w-[calc(100vw_-_2rem)] p-6 ${parameters.wide ? 'w-[688px]' : 'w-[300px]'}`}>
        <Story />
      </div>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof InsightCard>

/** Rising spend — bad news on an up arrow, because the caller said so. */
export const SpendToday: Story = { args: spendToday }

/** Rising missions landed — the same arrow, good news. */
export const MissionsLanded: Story = { args: missionsLanded }

/** Eval pass rate with a gap in the series — the line breaks, the label says so. */
export const PassRateWithGap: Story = { args: passRateWithGap }

/** A pre-formatted total carries no delta — there is nothing to subtract. */
export const NoBaseline: Story = {
  args: {
    eyebrow: 'Spend',
    title: 'Balance',
    value: '$1,204.66',
    description: 'Prepaid credits remaining. No prior reading on file.',
  },
}

/** The figure is still being computed: the word is the signal. */
export const Live: Story = {
  args: {
    eyebrow: 'Eval',
    title: 'Regression suite',
    value: 61,
    unit: '%',
    live: true,
    liveLabel: 'Updating',
    series: [55, 57, 58, 61],
  },
}

/** A producer divided by zero — the card refuses to print it as a reading. */
export const Unavailable: Story = {
  args: {
    eyebrow: 'Spend',
    title: 'Cost per run',
    value: Number.NaN,
    unit: 'USD',
    previous: 4,
    description: 'No runs in the window, so the quotient does not exist.',
  },
}

/** The four lane shapes side by side, as a dashboard row would mount them. */
export const LaneRow: Story = {
  parameters: { wide: true },
  render: () => (
    <div className="grid w-full min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-3">
      <InsightCard {...(SpendToday.args as React.ComponentProps<typeof InsightCard>)} />
      <InsightCard {...(MissionsLanded.args as React.ComponentProps<typeof InsightCard>)} />
      <InsightCard {...(PassRateWithGap.args as React.ComponentProps<typeof InsightCard>)} />
      <InsightCard {...(NoBaseline.args as React.ComponentProps<typeof InsightCard>)} />
    </div>
  ),
}
