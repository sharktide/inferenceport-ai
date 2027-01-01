.. meta::
   :description: InferencePort API reference: chat, responses, messages, images, video, audio, 3D, embeddings, decisions, realtime, batches and models on one base URL.

API reference
=============

The InferencePort API serves hosted models and platform services from one base
URL:

.. code-block:: text

   https://api.inferenceport.ai

Most applications use the **Pay-to-Go API** under ``/v1``: it is
OpenAI-compatible, billed per request from your wallet, and authenticated with
an :doc:`API key <../get-started/authentication>`.

Endpoints
---------

.. list-table::
   :widths: 36 44 20
   :header-rows: 1

   * - Endpoint
     - Does
     - Guide
   * - ``POST /v1/chat/completions``
     - Chat and multimodal text generation
     - :doc:`Pay-to-Go <p2g-api>`
   * - ``POST /v1/responses``, ``/v1/messages``
     - OpenAI Responses and Anthropic Messages protocols
     - :doc:`Protocols <text-protocols>`
   * - ``POST /v1/images/generations``, ``/edits``
     - Create and edit images
     - :doc:`Pay-to-Go <p2g-api>`
   * - ``POST /v1/videos``
     - Video jobs
     - :doc:`Video <video-async-api>`
   * - ``/v1/audio/…``
     - Speech, transcription, voice and music
     - :doc:`Audio <audio>`
   * - ``POST /v1/3d/generations``
     - 3D model jobs
     - :doc:`Pay-to-Go <p2g-api>`
   * - ``POST /v1/embeddings``
     - Text embeddings
     - :doc:`Embeddings <embeddings-api>`
   * - ``POST /v1/systemone``
     - Typed decisions with probabilities
     - :doc:`Decisions <decision-api>`
   * - ``WS /v1/realtime``
     - Live voice and streaming transcription
     - :doc:`Realtime <realtime-api>`
   * - ``/v1/files``, ``/v1/batches``
     - Asynchronous bulk jobs
     - :doc:`Batches <batches>`
   * - ``GET /v1/models``
     - Model catalog and aliases
     - :doc:`Models <models>`

Platform services
-----------------

* :doc:`Generation API <gen-api>` (``/gen``): chat and media against your
  subscription's quota.
* :doc:`AI Shield <shield>` (``/ai-shield``): risk detection.
* :doc:`Sparkboxes <../cloud/sparkboxes>` (``/v1/sparkboxes``): your own CPU
  endpoints.
* :doc:`Model deployments <../cloud/deployments>` (``/v1/deploy``).
* :doc:`Managed agents <../cloud/agents>` (``/v1/agents``).
* :doc:`Organizations <../cloud/organizations>` (``/v1/orgs``).
* :doc:`Rewards <rewards-system>` (``/v1/rewards``).
* :doc:`Buckets <buckets>`: S3-compatible storage.

Shared behavior
---------------

* :doc:`Authentication <../get-started/authentication>`
* :doc:`OAuth applications and delegated spending <oauth-apps>`
* :doc:`Billing and rate limits <../get-started/billing>`
* :doc:`Errors and retries <../get-started/errors>`
* :doc:`Signed media webhooks <media-webhooks>`
* :doc:`Media links and asset storage <media-links>`

.. toctree::
   :hidden:

   models
   OAuth applications <oauth-apps>
   Pay-to-Go API <p2g-api>
   Responses and Messages <text-protocols>
   Audio <audio>
   Video <video-async-api>
   Media links and storage <media-links>
   Media webhooks <media-webhooks>
   Embeddings <embeddings-api>
   Decisions <decision-api>
   Realtime <realtime-api>
   Files and batches <batches>
   Generation API <gen-api>
