import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

/**
 * The product type scale as one source of truth. Five roles, each mapping a
 * size to a weight and color so hierarchy is consistent across every page and
 * never re-invented inline. Marketing surfaces use `.text-display-lg` /
 * `.text-body-lg` from globals.css.
 */
const headingVariants = cva("text-fg", {
  variants: {
    level: {
      display: "text-[2rem] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-4xl",
      title: "text-xl font-semibold leading-tight tracking-[-0.01em]",
      section: "text-base font-semibold leading-snug",
      subsection: "text-sm font-semibold leading-snug",
    },
  },
  defaultVariants: { level: "title" },
});

export interface HeadingProps
  extends React.HTMLAttributes<HTMLHeadingElement>,
    VariantProps<typeof headingVariants> {
  asChild?: boolean;
}

export const Heading = React.forwardRef<HTMLHeadingElement, HeadingProps>(
  ({ className, level, asChild, ...props }, ref) => {
    const Comp = asChild ? Slot : "h2";
    return <Comp ref={ref} className={cn(headingVariants({ level }), className)} {...props} />;
  },
);
Heading.displayName = "Heading";

const textVariants = cva("", {
  variants: {
    variant: {
      body: "text-sm leading-relaxed text-fg-muted",
      "body-strong": "text-sm font-medium text-fg",
      label: "text-sm font-medium text-fg-muted",
      caption: "text-xs leading-relaxed text-fg-subtle",
      code: "font-mono text-xs text-fg-muted",
    },
  },
  defaultVariants: { variant: "body" },
});

export interface TextProps
  extends React.HTMLAttributes<HTMLParagraphElement>,
    VariantProps<typeof textVariants> {
  asChild?: boolean;
}

export const Text = React.forwardRef<HTMLParagraphElement, TextProps>(
  ({ className, variant, asChild, ...props }, ref) => {
    const Comp = asChild ? Slot : "p";
    return <Comp ref={ref} className={cn(textVariants({ variant }), className)} {...props} />;
  },
);
Text.displayName = "Text";

/** A subtle section eyebrow — sentence case, weighted, never uppercase-tracked. */
export function Eyebrow({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("text-xs font-semibold text-fg-subtle", className)} {...props} />;
}
