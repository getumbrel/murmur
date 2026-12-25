// The apps Murmur offers an agent: remote MCP servers, each hosted by the
// app's maker, that need nothing installed. Hermes has no catalog of its own
// to install from, so Murmur keeps this list, and apps.ts connects them.
//
// Taken from the last catalog Hermes had (0.23.6's optional-mcps/*/manifest.yaml):
// every entry served over HTTP. Each keeps the manifest's address, how it's
// signed into, the details it asks for and the tools it leaves out (or the
// only ones it keeps). Descriptions are Murmur's where the manifest's spoke of
// MCP rather than of the app.
//
// Left out are those that can't start a sign-in through Hermes: they only take
// apps they've approved (Algolia, Dropbox, Strava), want a developer app of
// your own (Asana, Hugging Face), or turn down Hermes's request (Indeed,
// Semgrep). One can still come through Nous (hosted-apps.ts), as Asana does.

export type CatalogApp = {
  name: string
  /** What it's for, in a line. */
  description: string
  /** 'oauth': signed into in the browser. 'none': nothing to sign in to. */
  auth_type: string
  /** Details the person gives first, each filling its ${NAME} in `url`. None are secrets. */
  required_env: { name: string; prompt: string; required: boolean }[]
  url: string | null
  /** The tools it leaves out, or the only ones it keeps, as Hermes's catalog set them. */
  tools?: { exclude: string[] } | { include: string[] }
}

type Entry = Omit<CatalogApp, 'required_env'> & Partial<Pick<CatalogApp, 'required_env'>>

const ENTRIES: Entry[] = [
  {
    name: 'airtable',
    description: 'Bases, tables, and records from your Airtable workspace.',
    auth_type: 'oauth',
    url: 'https://mcp.airtable.com/mcp',
  },
  {
    name: 'alltrails',
    description: 'AllTrails: find hikes and trails with reviews and ratings.',
    auth_type: 'none',
    url: 'https://www.alltrails.com/mcp',
  },
  {
    name: 'amplitude',
    description: 'Amplitude analytics: charts, dashboards, experiments, flags.',
    auth_type: 'oauth',
    url: 'https://mcp.amplitude.com/mcp',
  },
  {
    name: 'atlassian',
    description: 'Jira issues and Confluence pages.',
    auth_type: 'oauth',
    url: 'https://mcp.atlassian.com/v1/mcp/authv2',
  },
  {
    name: 'attio',
    description: 'CRM records, lists, and notes in Attio.',
    auth_type: 'oauth',
    url: 'https://mcp.attio.com/mcp',
    tools: { exclude: ['whoami', 'query-particle-sql'] },
  },
  {
    name: 'aws-knowledge',
    description: 'Authoritative AWS docs, API references, and best practices.',
    auth_type: 'none',
    url: 'https://knowledge-mcp.global.api.aws',
    tools: { exclude: ['aws___retrieve_skill'] },
  },
  {
    name: 'betterstack',
    description: 'Better Stack: logs, uptime monitors, incidents, and status pages.',
    auth_type: 'oauth',
    url: 'https://mcp.betterstack.com',
    tools: {
      exclude: [
        'search_documentation',
        'Search documentation',
        '*instructions*',
        'execute_query',
        'Execute query',
        'create_cloud_connection',
        'Create cloud connection',
        '*team_member*',
        '*team member*',
      ],
    },
  },
  {
    name: 'buildkite',
    description: 'CI/CD pipelines, builds, and test results from Buildkite.',
    auth_type: 'oauth',
    url: 'https://mcp.buildkite.com/mcp',
    tools: { exclude: ['access_token', 'get_job_env'] },
  },
  {
    name: 'calendly',
    description: 'Scheduling links, events, and invitees from Calendly.',
    auth_type: 'oauth',
    url: 'https://mcp.calendly.com',
    tools: { exclude: ['list_calendly_skills', 'load_calendly_skill'] },
  },
  {
    name: 'canva',
    description: 'Create, search, and manage Canva designs.',
    auth_type: 'oauth',
    url: 'https://mcp.canva.com/mcp',
  },
  {
    name: 'circleci',
    description: 'CircleCI: diagnose build failures, read logs, rerun workflows.',
    auth_type: 'oauth',
    url: 'https://mcp.circleci.com/v1/mcp',
    tools: { exclude: ['hello', 'download_usage_data'] },
  },
  {
    name: 'clickup',
    description: 'Tasks, docs, and workspaces in ClickUp.',
    auth_type: 'oauth',
    url: 'https://mcp.clickup.com/mcp',
  },
  {
    name: 'close',
    description: 'Sales CRM: leads, opportunities, calls, and emails.',
    auth_type: 'oauth',
    url: 'https://mcp.close.com/mcp',
    tools: {
      exclude: [
        'close_product_knowledge_search',
        'customized_builtin_labels',
        'search',
        'fetch',
        'paginate_search',
        'enrich_field',
        'schedule_voice_agent_call',
        'apply_voice_agent_update',
        'propose_voice_agent_update',
        'find_voice_agents',
        'find_agent_configs',
        'get_voice_agents',
        'get_voice_agent_overview_report',
        'get_voice_agent_performance_report',
      ],
    },
  },
  {
    name: 'cloudflare',
    description: 'DNS, Workers, and the rest of your Cloudflare account.',
    auth_type: 'oauth',
    url: 'https://mcp.cloudflare.com/mcp?codemode=false',
    tools: {
      exclude: [
        'docs',
        '*_radar_*',
        '*_accounts_magic_*',
        '*_accounts_mnm_*',
        '*_accounts_cni_*',
        '*_accounts_teamnet_*',
        '*_accounts_cloudforceone_*',
        '*_accounts_dlp_*',
        '*_accounts_devices*',
        '*_accounts_dex_*',
        '*_accounts_datasecurity_*',
        '*_accounts_emailsecurity_*',
        '*_accounts_scim_*',
        '*_accounts_gateway*',
        '*_accounts_zerotrust_*',
        '*_accounts_one_*',
        '*_accounts_brandprotection_*',
        '*_accounts_intel_*',
        '*_accounts_urlscanner_*',
        '*_accounts_vuln_scanner_*',
        '*_zones_securitycenter_*',
        '*_accounts_securitycenter_*',
        '*_zones_api_gateway_*',
        '*_zones_schema_validation*',
        '*_zones_token_validation*',
        '*_zones_waiting_rooms*',
        '*_accounts_addressing_*',
        '*_accounts_shares*',
        '*_accounts_slurper_*',
        '*_zones_web3_*',
        '*_accounts_flagship_*',
        '*_zones_secondary_dns_*',
        '*_accounts_secondary_dns_*',
        '*_user_load_balancers*',
      ],
    },
  },
  {
    name: 'cloudinary',
    description: 'Upload, search, and transform media assets in Cloudinary.',
    auth_type: 'oauth',
    url: 'https://asset-management.mcp.cloudinary.com/mcp',
  },
  {
    name: 'comfy-cloud',
    description: 'Generate images, video, audio, and 3D on Comfy Cloud.',
    auth_type: 'oauth',
    url: 'https://cloud.comfy.org/mcp',
    tools: {
      include: [
        'search_templates',
        'get_template',
        'get_template_schema',
        'search_models',
        'search_nodes',
        'get_node',
        'get_prompting_guide',
        'run_template',
        'submit_workflow',
        'partner_generate',
        'upload_file',
        'apply_slots',
        'get_job_status',
        'wait_for_job',
        'get_output',
        'use_previous_output',
        'cancel_job',
        'get_queue',
        'get_billing_status',
        'get_workflow_canvas_url',
      ],
    },
  },
  {
    name: 'context7',
    description: 'Up-to-date, version-specific library docs and code examples.',
    auth_type: 'none',
    url: 'https://mcp.context7.com/mcp',
  },
  {
    name: 'craft',
    description: 'Craft: structured docs, tasks, and personal knowledge base.',
    auth_type: 'oauth',
    url: 'https://mcp.craft.do/my/mcp',
  },
  {
    name: 'datadog',
    description: 'Logs, monitors, dashboards, and incidents from Datadog.',
    auth_type: 'oauth',
    url: 'https://mcp.datadoghq.com/api/unstable/mcp-server/mcp',
  },
  {
    name: 'deepwiki',
    description: 'Ask questions about any public GitHub repo (Devin’s DeepWiki).',
    auth_type: 'none',
    url: 'https://mcp.deepwiki.com/mcp',
  },
  {
    name: 'figma',
    description: 'Design context from your Figma files, and edits on the canvas.',
    auth_type: 'oauth',
    url: 'https://mcp.figma.com/mcp',
  },
  {
    name: 'fireflies',
    description: 'Meeting transcripts, summaries, and action items.',
    auth_type: 'oauth',
    url: 'https://api.fireflies.ai/mcp',
    tools: { exclude: ['fireflies_search', 'fireflies_fetch'] },
  },
  {
    name: 'gamma',
    description: 'Gamma: generate and edit AI presentations, docs, and sites.',
    auth_type: 'oauth',
    url: 'https://mcp.gamma.app/mcp',
    tools: { exclude: ['get_gamma_viewer_analytics', 'get_gamma_viewer_detail_analytics', 'get_gamma_card_analytics'] },
  },
  {
    name: 'gitlab',
    description: 'GitLab: issues, merge requests, pipelines, and repo context.',
    auth_type: 'oauth',
    url: 'https://gitlab.com/api/v4/mcp',
    tools: { exclude: ['get_mcp_server_version', 'list_duo_sessions'] },
  },
  {
    name: 'globalping',
    description: 'Ping, traceroute, DNS, and HTTP tests from global probes.',
    auth_type: 'oauth',
    url: 'https://mcp.globalping.dev/mcp',
    tools: { exclude: ['help', 'compareLocations', 'limits'] },
  },
  {
    name: 'grafana',
    description: 'Query metrics, logs, dashboards, alerts, and incidents from Grafana Cloud.',
    auth_type: 'oauth',
    url: 'https://mcp.grafana.com/mcp',
    tools: { exclude: ['ask_assistant', 'agento11y_*'] },
  },
  {
    name: 'intercom',
    description: 'Conversations, tickets, and customer data from Intercom.',
    auth_type: 'oauth',
    url: 'https://mcp.intercom.com/mcp',
  },
  {
    name: 'kiwi',
    description: 'Kiwi.com flight search: itineraries with direct booking links.',
    auth_type: 'none',
    url: 'https://mcp.kiwi.com',
    tools: { include: ['search-flight'] },
  },
  {
    name: 'klaviyo',
    description: 'Klaviyo marketing: campaigns, flows, segments, and reporting.',
    auth_type: 'oauth',
    url: 'https://mcp.klaviyo.com/mcp?core-tools-only=true&disable-tools-with-user-generated-content=true',
  },
  {
    name: 'linear',
    description: 'Find, create, and update Linear issues, projects, and comments.',
    auth_type: 'oauth',
    url: 'https://mcp.linear.app/mcp',
  },
  {
    name: 'microsoft-learn',
    description: 'Official Microsoft, Azure, and .NET docs and code samples.',
    auth_type: 'none',
    url: 'https://learn.microsoft.com/api/mcp',
  },
  {
    name: 'miro',
    description: 'Read and edit Miro boards, diagrams, and frames.',
    auth_type: 'oauth',
    url: 'https://mcp.miro.com/',
    tools: {
      exclude: ['diagram_create', 'diagram_get_dsl', 'layout_create', 'layout_get_dsl', 'layout_read', 'layout_update'],
    },
  },
  {
    name: 'mixpanel',
    description: 'Mixpanel analytics: events, funnels, retention, dashboards.',
    auth_type: 'oauth',
    url: 'https://mcp.mixpanel.com/mcp',
    tools: {
      exclude: [
        'Get-Experiment-Setup-Guidance',
        'Get-Experiment-Results-Interpretation-Guidance',
        'Explain-Experiment-Health-Check',
        'Run-Experiment-Pre-Launch-Checks',
        'Get-Feature-Flag-Setup-Guidance',
        'Get-Feature-Flag-Lifecycle-Guidance',
        'Display-Query',
        'Get-Lexicon-URL',
        'Bulk-Edit-Events',
        'Bulk-Edit-Properties',
      ],
    },
  },
  {
    name: 'monday',
    description: 'Boards, items, docs, and workflows in monday.com.',
    auth_type: 'oauth',
    url: 'https://mcp.monday.com/mcp',
    tools: {
      exclude: [
        'all_monday_api',
        'get_graphql_schema',
        'get_type_details',
        'get_sprint_summary',
        'create_notification',
      ],
    },
  },
  {
    name: 'motherduck',
    description: 'MotherDuck: query DuckDB cloud warehouses with SQL.',
    auth_type: 'oauth',
    url: 'https://api.motherduck.com/mcp',
    tools: {
      include: [
        'list_columns',
        'list_databases',
        'list_macros',
        'list_shares',
        'list_tables',
        'list_views',
        'query',
        'query_rw',
        'search_catalog',
      ],
    },
  },
  {
    name: 'n8n-official',
    description: 'Search and run your n8n workflows.',
    auth_type: 'oauth',
    url: '${N8N_MCP_SERVER_URL}',
    required_env: [
      {
        name: 'N8N_MCP_SERVER_URL',
        prompt: 'MCP Server URL (n8n Settings > Instance-level MCP > Connect; ends in /mcp-server/http)',
        required: true,
      },
    ],
  },
  {
    name: 'neon',
    description: 'Neon serverless Postgres: projects, branches, and SQL.',
    auth_type: 'oauth',
    url: 'https://mcp.neon.tech/mcp',
    tools: {
      exclude: [
        'search',
        'fetch',
        'list_docs_resources',
        'get_doc_resource',
        'query_logs',
        'list_log_fields',
        'list_log_field_values',
        'provision_neon_auth',
        'configure_neon_auth',
        'get_neon_auth_config',
      ],
    },
  },
  {
    name: 'netlify',
    description: 'Sites, deploys, and environment variables on Netlify.',
    auth_type: 'oauth',
    url: 'https://netlify-mcp.netlify.app/mcp',
  },
  {
    name: 'notion',
    description: 'Pages and databases from your Notion workspace.',
    auth_type: 'oauth',
    url: 'https://mcp.notion.com/mcp',
  },
  {
    name: 'paypal',
    description: 'Payments, invoices, and subscriptions in PayPal.',
    auth_type: 'oauth',
    url: 'https://mcp.paypal.com/sse',
  },
  {
    name: 'plaid',
    description: 'Plaid dashboard: integrations, Items, and usage debugging.',
    auth_type: 'oauth',
    url: 'https://api.dashboard.plaid.com/mcp/',
    tools: { exclude: ['plaid_get_tools_introduction'] },
  },
  {
    name: 'postman',
    description: 'Postman workspaces, collections, environments, and APIs.',
    auth_type: 'oauth',
    url: 'https://mcp.postman.com/minimal',
  },
  {
    name: 'prisma-postgres',
    description: 'Create and manage Prisma Postgres databases.',
    auth_type: 'oauth',
    url: 'https://mcp.prisma.io/mcp',
    tools: { exclude: ['search_prisma_documentation'] },
  },
  {
    name: 'railway',
    description: 'Railway: projects, services, deployments, and environments.',
    auth_type: 'oauth',
    url: 'https://mcp.railway.com',
    tools: { exclude: ['railway-agent'] },
  },
  {
    name: 'rentahuman',
    description: 'Find people and manage real-world work through RentAHuman.',
    auth_type: 'oauth',
    url: 'https://rentahuman.ai/api/mcp',
    tools: { include: ['search_humans', 'browse_taste_humans', 'list_bounties', 'search_bounties'] },
  },
  {
    name: 'robinhood',
    description: 'Robinhood agentic trading: portfolio, balances, and orders.',
    auth_type: 'oauth',
    url: 'https://agent.robinhood.com/mcp/trading',
    tools: {
      exclude: ['get_option_level_upgrade_info', 'get_popular_watchlists', 'follow_watchlist', 'unfollow_watchlist'],
    },
  },
  {
    name: 'sentry',
    description: 'Issues, stack traces, and error context from Sentry.',
    auth_type: 'oauth',
    url: 'https://mcp.sentry.dev/mcp',
  },
  {
    name: 'square',
    description: 'Catalog, orders, and payments in Square.',
    auth_type: 'oauth',
    url: 'https://mcp.squareup.com/sse',
  },
  {
    name: 'stripe',
    description: 'Payments, customers, and invoices in Stripe.',
    auth_type: 'oauth',
    url: 'https://mcp.stripe.com',
  },
  {
    name: 'supabase',
    description: 'Database, auth, and storage from your Supabase projects.',
    auth_type: 'oauth',
    url: 'https://mcp.supabase.com/mcp',
  },
  {
    name: 'todoist',
    description: 'Manage Todoist tasks and projects.',
    auth_type: 'oauth',
    url: 'https://ai.todoist.net/mcp',
    tools: { exclude: ['search', 'fetch', 'export-project-template', 'import-project-template'] },
  },
  {
    name: 'trivago',
    description: 'trivago hotel search: compare prices by city and dates.',
    auth_type: 'none',
    url: 'https://mcp.trivago.com/mcp',
  },
  {
    name: 'twelve-data',
    description: 'Stocks, forex, and crypto market data from Twelve Data.',
    auth_type: 'oauth',
    url: 'https://mcp.twelvedata.com/mcp',
    tools: { exclude: ['oauth_login', 'auth_status', 'oauth_configure', 'get_api_usage'] },
  },
  {
    name: 'twilio-docs',
    description: 'Twilio developer docs search (public beta, read-only).',
    auth_type: 'none',
    url: 'https://mcp.twilio.com/docs',
  },
  {
    name: 'unreal-engine',
    description: 'Drive the Unreal Engine 5.8 editor, on the same computer as Hermes.',
    auth_type: 'none',
    url: 'http://127.0.0.1:8000/mcp',
  },
  {
    name: 'vercel',
    description: 'Deployments, logs, and projects on Vercel.',
    auth_type: 'oauth',
    url: 'https://mcp.vercel.com',
  },
  {
    name: 'webflow',
    description: 'Sites, CMS collections, and pages in Webflow.',
    auth_type: 'oauth',
    url: 'https://mcp.webflow.com/mcp',
  },
  {
    name: 'wolfram',
    description: 'Wolfram|Alpha computation, math, and curated knowledge.',
    auth_type: 'none',
    url: 'https://agenttools.wolfram.com/mcp',
  },
  {
    name: 'wordpress-com',
    description: 'WordPress.com: posts, pages, drafts, stats, and comments.',
    auth_type: 'oauth',
    url: 'https://public-api.wordpress.com/wpcom/v2/mcp/v1',
  },
]

export const CATALOG: CatalogApp[] = ENTRIES.map((app) => ({ required_env: [], ...app }))

/** The catalog's apps by name. */
export const CATALOG_BY_NAME: ReadonlyMap<string, CatalogApp> = new Map(CATALOG.map((a) => [a.name, a]))
export const CATALOG_NAMES: ReadonlySet<string> = new Set(CATALOG_BY_NAME.keys())
