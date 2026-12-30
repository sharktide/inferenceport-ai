.. meta::
   :description: InferencePort organizations: shared wallet, roles, teams, API key budgets, model policy, audit logs, SAML SSO and plan limits.

Organizations
=============

An organization is a shared workspace. Members spend from one wallet, admins
set budgets and policy, and usage is reported by member, key and model. Create
one in the `console <https://console.inferenceport.ai>`__ or with
``ipx org`` (see :doc:`../cli/organizations`).

Plans
-----

.. list-table::
   :widths: 34 16 16 16 18
   :header-rows: 1

   * -
     - Free
     - Starter
     - Team
     - Enterprise
   * - Price per seat, per month
     - $0
     - $7.99
     - $20
     - Contact sales
   * - Members
     - 3
     - 25
     - 1,000
     - Unlimited
   * - Teams
     - None
     - 5
     - 200
     - Unlimited
   * - Organization API keys
     - 2
     - 20
     - Unlimited
     - Unlimited
   * - Audit log retention
     - 7 days
     - 30 days
     - 365 days
     - Up to 7 years
   * - Budgets, key limits, model policy
     - No
     - Yes
     - Yes
     - Yes
   * - SAML SSO, IP allowlists, audit streaming
     - No
     - No
     - Yes
     - Yes

Seats are billed apart from usage and follow the member list, with part months
prorated. See `pricing <https://inferenceport.ai/pricing.html>`__ for the full
comparison and current prices.

Roles
-----

.. list-table::
   :widths: 24 76
   :header-rows: 1

   * - Role
     - Can
   * - Owner
     - Everything, including deleting or transferring the organization
   * - Admin
     - Everything except delete, transfer and managing billing
   * - Billing manager
     - Manage billing; view members, teams and usage
   * - Auditor
     - Read-only view, including billing and the audit log
   * - Member
     - Use the wallet and create keys within the organization's limits

Controls
--------

* **Keys:** monthly budget, allowed models and modalities, rate limit,
  required expiry and, on Team and higher, IP allowlists.
* **Budgets:** per member, per key and a monthly limit for the organization,
  with email alerts.
* **Policy:** which models and modalities anyone in the organization may use.
* **Desktop policy:** cloud or local only, model downloads, imports, custom
  tools and server hosting in the :doc:`desktop app <../overview>`.
* **Security:** SAML single sign-on with just-in-time provisioning, enforced
  SSO and verified domains.
* **Audit:** a searchable log with CSV or JSON export and signed webhooks to
  your SIEM.

Bill requests to the organization
---------------------------------

Use an organization API key, or add the ``X-InferencePort-Org: <slug>`` header
to a signed-in request. The organization's policy and limits then apply.

API
---

Management routes live under ``/v1/orgs`` and need a signed-in session.

.. list-table::
   :widths: 42 58
   :header-rows: 1

   * - Path under ``/v1/orgs/{slug}``
     - Manages
   * - ``/members``, ``/invitations``, ``/teams``
     - People and groups
   * - ``/api-keys``
     - Organization keys
   * - ``/policies``, ``/desktop-policy``, ``/domains``, ``/sso``
     - Policy and sign-in
   * - ``/billing``
     - Plan, credits, invoices and ledger
   * - ``/usage/breakdown``, ``/usage/export``
     - Usage reports
   * - ``/audit``, ``/audit/export``
     - Audit log
   * - ``/deployments``, ``/sparkboxes``
     - Organization compute
