"use client";

import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  [
    "relative inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md",
    "text-sm font-medium select-none",
    "transition-[background-color,border-color,color] duration-150 ease-out",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
    "disabled:cursor-not-allowed",
    "[&_svg]:shrink-0",
  ],
  {
    variants: {
      // Four tiers + two modifiers. One primary per surface; hierarchy is
      // carried by fill/weight, never by a second accent color.
      variant: {
        primary:
          "bg-brand text-brand-fg hover:bg-brand-hover disabled:bg-surface-2 disabled:text-fg-subtle",
        secondary:
          "bg-surface-2 text-fg border border-line-strong hover:bg-surface-3 disabled:bg-surface-1 disabled:text-fg-subtle disabled:border-line",
        ghost:
          "bg-transparent text-fg-muted hover:bg-surface-2 hover:text-fg disabled:text-fg-subtle disabled:hover:bg-transparent",
        outline:
          "bg-transparent text-fg border border-line-strong hover:bg-surface-2 hover:border-line-strong disabled:text-fg-subtle",
        destructive:
          "bg-danger text-brand-fg hover:bg-danger-hover disabled:bg-surface-2 disabled:text-fg-subtle",
        link: "h-auto bg-transparent p-0 text-brand-text underline-offset-4 hover:underline disabled:text-fg-subtle disabled:no-underline",
      },
      size: {
        sm: "h-8 gap-1.5 px-3 text-[13px] [&_svg]:size-4",
        default: "h-9 px-3.5 [&_svg]:size-4",
        lg: "h-11 px-5 text-[15px] [&_svg]:size-[18px]",
        xl: "h-12 px-6 text-base [&_svg]:size-5",
        icon: "size-9 [&_svg]:size-[18px]",
        "icon-sm": "size-8 [&_svg]:size-4",
        "icon-lg": "size-11 [&_svg]:size-5",
      },
    },
    defaultVariants: { variant: "primary", size: "default" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, loading = false, children, disabled, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    const content = (
      <>
        {loading && <Loader2 className="animate-spin" aria-hidden />}
        {children}
      </>
    );
    return (
      <Comp
        ref={ref}
        className={cn(buttonVariants({ variant, size }), className)}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        {...props}
      >
        {asChild ? children : content}
      </Comp>
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
