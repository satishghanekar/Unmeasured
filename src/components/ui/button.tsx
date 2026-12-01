import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * shadcn/ui Button, re-tuned for the kitchen:
 * - every size is at least 48px tall (WCAG 2.5.8 asks 24px; we go well past it)
 * - `kitchen` is the Capture / Cook Mode size: 56px on phones, 64px on tablets (SPEC §3)
 */
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg font-semibold transition-colors focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-55 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:size-5',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary-strong',
        secondary: 'bg-sunken text-foreground hover:bg-accent hover:text-accent-foreground',
        outline: 'border-2 border-input bg-card text-foreground hover:bg-sunken',
        ghost: 'text-foreground hover:bg-sunken',
        destructive: 'bg-destructive text-destructive-foreground hover:opacity-90',
        link: 'text-primary-strong underline underline-offset-4 hover:no-underline px-0',
      },
      size: {
        default: 'min-h-12 px-5 text-base',
        sm: 'min-h-12 px-4 text-sm',
        lg: 'min-h-14 px-6 text-lg',
        kitchen: 'min-h-14 min-w-14 px-6 text-lg md:min-h-16 md:min-w-16',
        icon: 'size-12',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, asChild = false, ...props }, ref) => {
  const Comp = asChild ? Slot : 'button';
  return <Comp ref={ref} className={cn(buttonVariants({ variant, size }), className)} {...props} />;
});
Button.displayName = 'Button';

export { buttonVariants };
