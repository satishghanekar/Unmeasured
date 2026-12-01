import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { cn } from '@/lib/utils';

/** Status badges always carry an icon AND a text label (SPEC §3: never colour alone). */
const badgeVariants = cva('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-sm font-semibold [&_svg]:size-4 [&_svg]:shrink-0', {
  variants: {
    tone: {
      neutral: 'bg-sunken text-muted-foreground',
      accent: 'bg-accent text-accent-foreground',
      verified: 'bg-verified-tint text-verified',
      pending: 'bg-pending-tint text-pending',
      danger: 'bg-danger-tint text-danger',
    },
  },
  defaultVariants: { tone: 'neutral' },
});

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}
