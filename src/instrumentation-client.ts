import { watchExtensionHydrationAttributes } from "@/lib/extension-hydration";

// Next may await streamed content after this runs. Watch for ColorZilla's marker
// throughout that gap, preserving React's checks for every other attribute.
watchExtensionHydrationAttributes();
