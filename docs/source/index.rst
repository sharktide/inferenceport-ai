.. meta::
   :description: Documentation for InferencePort AI: one API for hosted models, serverless CPU inference, model deployments, managed agents, S3-compatible storage, AI Shield and the desktop app.

InferencePort AI documentation
==============================

.. container:: ip-hero

   One platform for AI models and the infrastructure around them. Call hosted
   models through ``https://api.inferenceport.ai/v1``, run your own on
   dedicated compute, store data and screen abuse from a single workspace.

   * :doc:`Start with the quickstart <get-started/quickstart>`
   * :doc:`API reference <api/index>`
   * :doc:`Platform overview <get-started/platform>`

Build
-----

.. container:: ip-cards

   * .. image:: _static/products/model-api.webp
        :alt:

     :doc:`Model API <api/index>`

     Text, image, video, audio, 3D, embeddings, decision and realtime models
     behind one key.

   * .. image:: _static/products/ipai-3.webp
        :alt:

     :doc:`IPAI-3 <cloud/ipai-3>`

     Our adaptive model family: Flash, Pro, Max and Ultra.

   * .. image:: _static/products/agents.webp
        :alt:

     :doc:`Managed agents <cloud/agents>`

     Your prompt, model and MCP tools, called like any other model.

   * .. image:: _static/products/nav-council.webp
        :alt:

     :doc:`Council MCP <cloud/council>`

     Several models answer, review each other and return one result.

Run and protect
---------------

.. container:: ip-cards

   * .. image:: _static/products/sparkboxes.webp
        :alt:

     :doc:`Sparkboxes <cloud/sparkboxes>`

     Serverless CPU endpoints for open-weight models that hibernate when idle.

   * .. image:: _static/products/deployments.webp
        :alt:

     :doc:`Model deployments <cloud/deployments>`

     Turn on an open model and call it through the unified API.

   * .. image:: _static/products/buckets.webp
        :alt:

     :doc:`Buckets <api/buckets>`

     S3-compatible object storage for datasets, weights and outputs.

   * .. image:: _static/products/shield.webp
        :alt:

     :doc:`AI Shield <api/shield>`

     Risk scores for signups, prompts, requests, files and more.

Manage and work
---------------

.. container:: ip-cards

   * .. image:: _static/products/nav-organizations.webp
        :alt:

     :doc:`Organizations <cloud/organizations>`

     Shared wallet, roles, budgets, model policy, audit logs and SSO.

   * .. image:: _static/products/nav-cli.webp
        :alt:

     :doc:`ipx CLI <cli/index>`

     The platform from your terminal and CI pipelines.

   * .. image:: _static/products/nav-desktop.webp
        :alt:

     :doc:`Desktop app <overview>`

     Run local models on Windows, macOS and Linux.

   * .. image:: _static/products/lightning.webp
        :alt:

     :doc:`Generation API <api/gen-api>`

     Chat and media generation against your subscription's quota.

Common tasks
------------

.. container:: ip-links

   * :doc:`Make your first request <get-started/quickstart>`
   * :doc:`Create and restrict API keys <get-started/authentication>`
   * :doc:`Understand credits and limits <get-started/billing>`
   * :doc:`Pick a model <api/models>`
   * :doc:`Use the OpenAI or Anthropic SDK <api/text-protocols>`
   * :doc:`Run a batch job <api/batches>`
   * :doc:`Generate video <api/video-async-api>`
   * :doc:`Receive media webhooks <api/media-webhooks>`
   * :doc:`Build a voice app <api/realtime-api>`

.. toctree::
   :hidden:
   :caption: Get started

   get-started/platform
   get-started/quickstart
   get-started/authentication
   get-started/billing
   get-started/errors

.. toctree::
   :hidden:
   :caption: Model API

   api/index

.. toctree::
   :hidden:
   :caption: Models and agents

   IPAI-3 <cloud/ipai-3>
   cloud/agents
   cloud/council

.. toctree::
   :hidden:
   :caption: Compute and storage

   Sparkboxes <cloud/sparkboxes>
   cloud/deployments
   Buckets <api/buckets>

.. toctree::
   :hidden:
   :caption: Security and workspace

   AI Shield <api/shield>
   cloud/organizations
   Rewards <api/rewards-system>

.. toctree::
   :hidden:
   :caption: Command line (ipx)

   ipx CLI <cli/index>

.. toctree::
   :hidden:
   :caption: Desktop app

   overview
   getting-started
   download-guide
   user-guide
   troubleshooting
   integrations
   developer/index
   contributing/index
