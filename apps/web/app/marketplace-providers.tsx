"use client";

import { createDOMRenderer, RendererProvider, renderToStyleElements } from "@fluentui/react-components";
import { MarketplaceProvider } from "@marketplace/ui/provider";
import { useServerInsertedHTML } from "next/navigation";
import { useState, type ReactNode } from "react";

export function MarketplaceProviders({ children }: { children: ReactNode }) {
  const [renderer] = useState(() => createDOMRenderer());

  useServerInsertedHTML(() => {
    const styles = renderToStyleElements(renderer);
    // Keep the rule cache so later streaming flushes emit only new rules.
    renderer.stylesheets = {};
    return <>{styles}</>;
  });

  return (
    <RendererProvider renderer={renderer}>
      <MarketplaceProvider>{children}</MarketplaceProvider>
    </RendererProvider>
  );
}
