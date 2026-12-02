"use client";

import { useState } from "react";
import { Button, Card } from "@/components/ui";

const CODE = "font-mono text-[11.5px] bg-panel border border-line rounded-md px-3 py-2 overflow-x-auto whitespace-pre";

/**
 * Settings > Developers: the hosted MCP server (app/api/mcp/route.ts) and how
 * each client adds it. Every step is a URL and a sign-in: clients discover
 * the OAuth endpoints from the 401 the route answers with (RFC 9728), and the
 * token an owner or admin approves on /oauth/authorize is an API key like
 * the ones on this tab (lib/oauth/codes.ts), so it shows up in the list
 * above and is revoked the same way.
 */
export function ConnectAiToolsCard({ mcpUrl }: { mcpUrl: string }) {
  const [copied, setCopied] = useState(false);
  const clients: { name: string; steps: React.ReactNode }[] = [
    {
      name: "Claude",
      steps: <>Settings → Connectors → Add custom connector, paste the URL, then sign in to AltoRank when asked.</>,
    },
    {
      name: "Claude Code",
      steps: <pre className={`${CODE} m-0`}>{`claude mcp add --transport http altorank ${mcpUrl}`}</pre>,
    },
    {
      name: "ChatGPT",
      steps: <>Add a custom connector with the URL in ChatGPT&rsquo;s connector settings, and sign in to AltoRank when asked.</>,
    },
    {
      name: "Cursor",
      steps: <pre className={`${CODE} m-0`}>{`// ~/.cursor/mcp.json\n{ "mcpServers": { "altorank": { "url": "${mcpUrl}" } } }`}</pre>,
    },
  ];

  return (
    <Card title="Connect AI tools">
      <p className="m-0 mb-3 text-[12.5px] text-ink-3">
        AltoRank&rsquo;s tools in any MCP client. By default a connection reads and writes new drafts into review;
        tick write access on the consent screen to let it edit drafts or move the plan. Nothing it can call approves a draft.
      </p>
      <div className="mb-4 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-line bg-panel px-3 py-2 font-mono text-[12px]" data-testid="mcp-url">
          {mcpUrl}
        </code>
        <Button
          type="button"
          size="sm"
          onClick={async () => {
            await navigator.clipboard.writeText(mcpUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          }}
        >
          {copied ? "Copied" : "Copy URL"}
        </Button>
      </div>
      <dl className="m-0 grid grid-cols-[110px_1fr] items-start gap-x-4 gap-y-3 text-[12.5px] text-ink-2">
        {clients.map((c) => (
          <div key={c.name} className="contents">
            <dt className="pt-0.5 font-medium text-ink">{c.name}</dt>
            <dd className="m-0 min-w-0">{c.steps}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
