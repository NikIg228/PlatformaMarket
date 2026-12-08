"use client";
import type { ReactNode } from "react";
import { Workspace } from "../workspaces/workspace";

export function ClinicEntry({ children }: { children: ReactNode }) {
  return <Workspace role="clinic">{children}</Workspace>;
}
