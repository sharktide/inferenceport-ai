.. meta::
   :description: How InferencePort AI fits together: hosted model API, compute, agents, storage, security, organizations and the desktop app, and which API to use.

Platform overview
=================

InferencePort AI is a cloud platform for AI applications, run by InferencePort
LLC. Your application chooses which services to call. A workspace (your own
account or an organization) ties them together with shared billing, access
controls and usage reports.

Products
--------

.. list-table::
   :widths: 28 72
   :header-rows: 1

   * - Product
     - What it does
   * - :doc:`Model API <../api/index>`
     - OpenAI-compatible gateway to hosted text, image, video, audio, 3D,
       embedding, decision and realtime models.
   * - :doc:`IPAI-3 <../cloud/ipai-3>`
     - InferencePort's adaptive model family.
   * - :doc:`Managed agents <../cloud/agents>`
     - Hosted agents with their own instructions and MCP tools.
   * - :doc:`Council MCP <../cloud/council>`
     - Multi-model review from any MCP client.
   * - :doc:`Sparkboxes <../cloud/sparkboxes>`
     - Dedicated serverless CPU endpoints that hibernate when idle.
   * - :doc:`Model deployments <../cloud/deployments>`
     - Open models switched on for a monthly fee plus usage.
   * - :doc:`Buckets <../api/buckets>`
     - S3-compatible object storage (preview).
   * - :doc:`AI Shield <../api/shield>`
     - Fraud, abuse and prompt-attack detection.
   * - :doc:`Organizations <../cloud/organizations>`
     - Team billing, roles, budgets and policy.
   * - :doc:`ipx CLI <../cli/index>`
     - Everything above from a terminal.
   * - :doc:`Desktop app <../overview>`
     - Local models on your own computer, with optional cloud features.

Ways to use it
--------------

.. list-table::
   :widths: 30 40 30
   :header-rows: 1

   * - You want to
     - Use
     - Billed by
   * - Put models in your product
     - :doc:`Pay-to-Go API <../api/p2g-api>` (``/v1``)
     - Wallet credits, per request
   * - Chat and create media yourself
     - `Lightning chat <https://inferenceport.ai/lightning.html>`__ or the
       :doc:`Generation API <../api/gen-api>` (``/gen``)
     - Subscription plan quotas
   * - Run models offline
     - :doc:`Desktop app <../getting-started>`
     - Free local use

An example workflow
-------------------

A support team wants a draft reply for every ticket, with a person approving
each one. The backend calls each service and passes only what the next step
needs:

#. Screen the incoming message with :doc:`AI Shield <../api/shield>` and hold
   suspicious ones for review.
#. Classify the ticket with a model on a :doc:`Sparkbox <../cloud/sparkboxes>`.
#. Draft a reply through ``/v1/chat/completions``, with a hosted model or a
   :doc:`managed agent <../cloud/agents>`.
#. After approval, store the final reply in :doc:`Buckets <../api/buckets>`.
#. Review spend by service in the :doc:`organization <../cloud/organizations>`
   workspace.

Where to manage things
----------------------

* **Developer console:** `console.inferenceport.ai <https://console.inferenceport.ai>`__
  for API keys, credits, usage, playgrounds and organizations.
* **Status:** `service status page <https://stats.uptimerobot.com/N1MpjMQC4U>`__.
* **Pricing:** `inferenceport.ai/pricing <https://inferenceport.ai/pricing.html>`__.
* **Legal:** `security, privacy and terms <https://inferenceport.ai/security.html>`__.
* **Contact:** feedback@inferenceport.ai
