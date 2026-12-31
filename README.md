# Bump AI Builder

Bump AI is an alternative to Lovable for agencies and teams that want to run their own app builder. Build a Shopify storefront, a client portal with PostgreSQL or a subscription app with Stripe. Keep the code in GitHub and publish on infrastructure you control.

Start with a prompt, upload a ZIP project or recreate selected pages from your website. Use the platform key or **bring your own API key (BYOK)** to pay your provider directly and spend fewer Bump credits.

[![Watch Bump AI build Aurelle. The prompt and five generated product images appear beside the live jewellery storefront.](readme-assets/walkthrough.webp)](https://www.youtube.com/watch?v=l52HLaFwKgs)

**[Watch the full walkthrough](https://www.youtube.com/watch?v=l52HLaFwKgs)** (9:51) · [BYOK at 3:15](https://www.youtube.com/watch?v=l52HLaFwKgs&t=195s) · [Connectors at 5:00](https://www.youtube.com/watch?v=l52HLaFwKgs&t=300s) · [Visual editing at 6:31](https://www.youtube.com/watch?v=l52HLaFwKgs&t=391s) · [Publishing at 8:13](https://www.youtube.com/watch?v=l52HLaFwKgs&t=493s)

[Why Bump AI](#why-use-bump-ai) · [Builder](#inside-the-builder) · [Workspaces](#workspaces-and-sharing) · [BYOK](#bring-your-own-api-key) · [Databases](#databases-and-user-accounts) · [Integrations](#integrations) · [Admin panel](#admin-panel-for-paid-plans) · [Pricing](#pricing-and-licensing) · [Deployment](#deployment-and-support)

## Why use Bump AI?

We spent a year building Bump AI. Much of that time went into what happens after someone clicks **Build**. If you’re creating your own app builder, you can start with that infrastructure in place and spend your time on the features your customers need.

Take a simple request from a jewellery store owner. They want customers to choose a ring size before checkout. While the owner tests the change, shoppers need to keep using the current store, even if the new code fails to compile.

![A request goes to an isolated runner. WebSockets return progress to the editor. Failed builds enter a limited repair loop. The owner reviews the size picker in a private preview and decides when to publish it.](readme-assets/build-flow.png)

* **Concurrent builds.** When several teams start work at once, the runner controller checks capacity, queues requests and assigns isolated workspaces. It keeps runners ready for new projects and retires idle ones.
* **Interrupted conversations.** The editor reconnects when a WebSocket drops. If someone revises an earlier prompt, the builder replays the conversation up to that point, keeping later replies out of the new request.
* **Failed builds.** The builder uses compiler feedback to guide repairs and limits retries. It saves changed files even when verification fails. Fixing an import does not require generating the product photos again.
* **Safe releases.** The router keeps preview traffic separate from published sites and custom domains. The store owner can test the new picker privately before publishing it.

For example, an agency creating a storefront builder for jewellers can reuse the editor, build system and Shopify connector. Its team can focus on sizing guides, engraving options and how each merchant brings their catalog online.

## Inside the builder

The Aurelle store above started with a single request in the walkthrough.

> Build an ecommerce store for selling jewellery.

Bump AI asked whether to connect Shopify or use a sample catalog. Danish chose a demo so he could review the layout and five generated product images before connecting a real store.

* **Plan the work.** Use Plan mode to discuss a feature and review the proposed changes. Switch to Build when you are ready to implement them.
* **Edit the app.** Click an element in the live preview, mark up a change or open the code editor. Check the result at desktop and phone sizes.
* **Review changes.** Inspect the files changed by a build, restore an earlier checkpoint or sync changes in both directions with a GitHub branch.

<details>
<summary><strong>Alder &amp; Vale</strong> · See the original prompt and the law firm website it produced</summary>

![The builder shows a request for a professional law firm demo, two generated images and a live preview with a consultation button.](readme-assets/consultation.webp)

</details>

<details>
<summary><strong>Butter &amp; Bloom</strong> · Compare the bakery storefront on desktop and mobile</summary>

<p align="center">
  <img src="public/landing/butter-bloom-desktop.webp" width="75%" alt="Butter and Bloom bakery on desktop with a seasonal cake and a link to the menu">
  <img src="public/landing/butter-bloom-mobile.webp" width="22%" alt="The bakery on a phone with the cake below the menu button">
</p>

</details>

## Workspaces and sharing

Keep client projects in separate workspaces. Each workspace has its own members, projects, credit budget and publishing rules. For example, a designer can edit a store, a client can review the preview and a team lead can decide when to publish.

* **Manage team access.** Assign Owner, Admin, Editor or Viewer roles. Choose who can publish and whether members can create invitation or preview links.
* **Control spending.** Set a shared credit limit and a monthly cap for each member. With a workspace limit of 1,000 credits and a designer’s limit of 200, the designer can use up to 200 of the shared 1,000. Leave a member’s limit blank to apply only the shared budget.
* **Invite a project collaborator.** Use email or an invitation link to grant access to one project. Choose **Can edit** or, where enabled, **Can view**. Change or remove access later.
* **Collect feedback before launch.** Create a preview link without publishing. Anyone with the link can open it for seven days. Allow comments, turn them off or revoke the link early.
* **Share a private app.** Restrict a published app to your workspace or selected members. Send them the app link without giving them access to the editor.

## Bring your own API key

With the platform key, your team can start building without setting up individual provider accounts. With BYOK, each builder can choose a provider and model from those enabled on your installation. The builder supports **OpenAI, Gemini, OpenCode, Ollama and DeepSeek**.

Your provider bills you for model usage. Bump credits cover active build time and images Bump generates. Leaving the editor open uses no runtime credits. For example, changing the checkout copy while reusing the existing photos incurs no new image charges.

<details>
<summary>See how to add a provider key</summary>

<p align="center">
  <img src="readme-assets/byok.webp" width="540" alt="Add API key dialog with OpenCode selected and empty label and key fields">
</p>

</details>

<details>
<summary>See how project usage breaks down by build time and images</summary>

The Usage panel separates platform builds, BYOK runtime and generated images. Filter by date or funding source to review a particular billing period.

![Project usage chart with separate totals for platform builds, BYOK runtime and generated images.](readme-assets/usage.webp)

</details>

## Databases and user accounts

**Bump AI Database** gives each app access to PostgreSQL when it needs persistent data. For a client portal, you could store support requests and comments in two tables, then use row level security to control which records each customer can read or edit.

Inspect tables and export project data from the builder. Let customers sign in with Google or an email and password. Their accounts are separate from the workspace members who build the app. If your team already uses Supabase, connect that project instead.

## Integrations

Connect services in your workspace, then ask the builder to use them in a project. For example, a booking app can save appointments in PostgreSQL, collect a deposit through Stripe and send a confirmation through Resend.

<table>
  <thead>
    <tr><th colspan="2">Service</th><th>What you can do</th></tr>
  </thead>
  <tbody>
    <tr>
      <td width="60" align="center"><img src="readme-assets/icons/shopify.png" width="28" height="28" alt="" align="middle"></td>
      <td><strong>Shopify</strong></td>
      <td>Design a custom storefront around a merchant’s products, variants, prices, inventory and cart. Send customers to Shopify for checkout.</td>
    </tr>
    <tr>
      <td width="60" align="center"><img src="readme-assets/icons/stripe.png" width="28" height="28" alt="" align="middle"></td>
      <td><strong>Stripe</strong></td>
      <td>Sell products or subscriptions with Stripe Checkout. Review payments, adjustments and revenue inside the project.</td>
    </tr>
    <tr>
      <td width="60" align="center"><img src="readme-assets/icons/github.png" width="28" height="28" alt="" align="middle"></td>
      <td><strong>GitHub</strong></td>
      <td>Sync the project with a repository. The separate GitHub API connector lets your app work with repositories, issues and pull requests.</td>
    </tr>
    <tr>
      <td width="60" align="center"><img src="readme-assets/icons/supabase.png" width="28" height="28" alt="" align="middle"></td>
      <td><strong>Supabase</strong></td>
      <td>Use an existing Supabase database and Supabase Auth for your app.</td>
    </tr>
    <tr>
      <td width="60" align="center"><img src="readme-assets/icons/resend.png" width="28" height="28" alt="" align="middle"></td>
      <td><strong>Resend</strong></td>
      <td>Send booking confirmations, receipts and account emails from your verified domain.</td>
    </tr>
    <tr>
      <td width="60" align="center"><img src="readme-assets/icons/search-console.png" width="28" height="28" alt="" align="middle"></td>
      <td><strong>Google Search Console</strong></td>
      <td>Verify a published site, submit its sitemap and see which searches bring people to it.</td>
    </tr>
  </tbody>
</table>

<details>
<summary>See the Connectors panel</summary>

![Available connectors for email, commerce, payments, GitHub, search, Bump AI Database and Supabase.](readme-assets/connectors.webp)

</details>

## Publishing and analytics

Review security findings and dependency issues before release. Ask the builder to fix a finding, then test the change in preview. Publish to a subdomain or connect a custom domain over HTTPS. Later edits stay in preview until you publish again.

With analytics enabled, you can see visits, page views, traffic sources, countries, devices and browsers for each app. Use Search Console alongside these reports to see how people discover the site.

## Admin panel for paid plans

The private admin panel helps operators manage the entire platform across workspaces.

* **Subscribers and billing.** Track monthly subscriber trends, look up a workspace by owner or plan and review its invoice and credit history.
* **Operations.** Monitor active sessions, project activity, token usage, infrastructure health and cost forecasts.
* **Customer support.** Find a user or project, review feedback and manage ticket status and priority.

**Admin access is available only on paid plans by agreement.** The panel and our private starter templates are distributed separately. You can use your own starter with this repository.

## Pricing and licensing

| Plan | Price in USD | What it covers |
| --- | --- | --- |
| Community | Free | Individuals and teams of up to five building their own apps, including apps they sell |
| Agency | $99 per month | Up to 20 new projects per month, including client work |
| Business | Custom quote | A monthly project limit tailored to your team |
| Enterprise | $999 per month | Unlimited projects for your organization and its clients |
| White label | 5% of builder revenue | Offering the builder itself to customers under a separate agreement |

Client work requires a commercial agreement, even for a solo developer. Edits to existing projects do not count toward the monthly limit. The 5% share applies to revenue from offering the builder itself. Sales of finished apps are excluded.

These prices cover the software license. Cloud and AI provider costs are separate. See the [community license](LICENSE) and [commercial terms](COMMERCIAL.md).

## Deployment and support

A complete installation requires **Google Cloud, Cloudflare and a compatible project starter**. The local tools support development and testing.

**For the full documentation, email Danish at** [danishbangash@gmail.com](mailto:danishbangash@gmail.com). We share the setup and engineering guides directly. Tell us what you want to build and which cloud services you already have in place so we can point you to the quickest setup path.

We can also walk you through configuration, deployment and your first test build. Setup assistance starts at $100 per engagement. We can include onboarding in a revenue sharing agreement. We welcome contributions for other hosting platforms.
