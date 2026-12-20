"use client";

import { createContext } from "react";

/** Presentation only. Server checks protect every preview entitlement. */
export const FreePreviewContext = createContext(false);

export function FreePreviewProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  return <FreePreviewContext.Provider value={enabled}>{children}</FreePreviewContext.Provider>;
}
