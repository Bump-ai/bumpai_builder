"use client";

import { useSyncExternalStore } from "react";

export type ToastVariant = "default" | "success" | "destructive" | "warning" | "info";

export interface Toast {
  id: string;
  title: string;
  description?: string;
  variant: ToastVariant;
  duration: number;
}

type ToastInput = {
  title: string;
  description?: string;
  variant?: ToastVariant;
  duration?: number;
};

let toasts: Toast[] = [];
const listeners = new Set<() => void>();
let counter = 0;

function emit() {
  for (const l of listeners) l();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot() {
  return toasts;
}

/** Fire a toast from anywhere (components or plain functions). */
export function toast(input: ToastInput) {
  const id = `t${++counter}`;
  const t: Toast = {
    id,
    title: input.title,
    description: input.description,
    variant: input.variant ?? "default",
    duration: input.duration ?? 3500,
  };
  toasts = [t, ...toasts].slice(0, 4);
  emit();
  if (t.duration !== Infinity) {
    setTimeout(() => dismissToast(id), t.duration);
  }
  return id;
}

export function dismissToast(id: string) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function useToasts() {
  return useSyncExternalStore(subscribe, getSnapshot, () => toasts);
}
