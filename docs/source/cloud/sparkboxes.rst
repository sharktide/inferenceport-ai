.. meta::
   :description: Sparkboxes run open-weight models on dedicated serverless CPU endpoints that hibernate when idle. Deploy with the API, pick a size and pay for active compute.

Sparkboxes: serverless CPU inference
====================================

A Sparkbox is a dedicated endpoint for one public Hugging Face model, running
on CPU. It builds once, hibernates when idle and resumes on the next request.
Compute billing stops while it is hibernated.

Lifecycle
---------

#. **Build.** The model revision is pinned, the runtime environment is built
   and compatibility is checked before an endpoint appears.
#. **Active.** The endpoint serves requests and stays warm for the keep-alive
   window you chose (0 to 300 seconds).
#. **Hibernated.** The runtime state is saved. No compute charges.
#. **Resume.** The next request restores the saved state. Resume time varies
   with model, size and runtime.

Deploy one
----------

The `console <https://console.inferenceport.ai>`__ has a deployment wizard.
With the API, first check that the model fits:

.. code-block:: bash

   curl -X POST https://api.inferenceport.ai/v1/sparkboxes/compatibility \
     -H "Authorization: Bearer YOUR_SESSION_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"model_id": "BAAI/bge-small-en-v1.5", "vcpus": 2, "ram_gib": 4}'

Then create it with the same body, plus any options:

.. code-block:: bash

   curl -X POST https://api.inferenceport.ai/v1/sparkboxes \
     -H "Authorization: Bearer YOUR_SESSION_TOKEN" \
     -H "Idempotency-Key: $(uuidgen)" \
     -H "Content-Type: application/json" \
     -d '{
       "model_id": "BAAI/bge-small-en-v1.5",
       "runtime": "auto",
       "vcpus": 2,
       "ram_gib": 4,
       "keep_alive_seconds": 15
     }'

``Idempotency-Key`` (a UUID) makes a retried create return the same Sparkbox
instead of building a second one. Creating and deleting need a signed-in
session, or an API key with both the ``sparkboxes`` and ``management`` scopes.
In an organization, only owners and admins can manage Sparkboxes.

Request fields
^^^^^^^^^^^^^^

.. list-table::
   :widths: 28 72
   :header-rows: 1

   * - Field
     - Meaning
   * - ``model_id``
     - Public Hugging Face repository, ``owner/name``, or its model page
       address (``https://huggingface.co/owner/name``). Required.
   * - ``runtime``
     - ``auto`` (default) or a runtime name from
       ``GET /v1/sparkboxes/capabilities``.
   * - ``vcpus``, ``ram_gib``
     - A supported pair: 1/1, 1/2, 2/2, 2/4, 4/4, 4/8 or 8/8.
   * - ``keep_alive_seconds``
     - Idle time before hibernating, 0 to 300. Default 15.
   * - ``library_versions``, ``extra_dependencies``
     - Version pins and extra packages for the Transformers runtimes.
   * - ``trust_remote_code``
     - Allow the repository's custom model code. Off by default. Enable it
       only for repositories you trust.

Call it
-------

Each Sparkbox has its own base URL, shown in the console:

.. code-block:: text

   https://api.inferenceport.ai/spark/{workspace_id}/{sparkbox_id}/v1

.. list-table::
   :widths: 45 55
   :header-rows: 1

   * - Route
     - For
   * - ``POST …/v1/chat/completions``
     - Text-generation models
   * - ``POST …/v1/embeddings``
     - Embedding models
   * - ``POST …/predict`` (outside ``/v1``)
     - Every other task

.. code-block:: python

   import os
   from openai import OpenAI

   client = OpenAI(
       api_key=os.environ["IP_API_KEY"],
       base_url=os.environ["SPARKBOX_BASE_URL"],  # ends in /v1
   )
   response = client.embeddings.create(
       model="sparkbox/YOUR_SPARKBOX_ID",
       input="Make this searchable.",
   )

You can also call ``/v1/chat/completions`` and ``/v1/embeddings`` on the main
API with ``model`` set to ``sparkbox/<id>``. The ID is not a credential: every
call still needs a key that owns the workspace.

Chat requests take ``messages``, ``max_tokens`` (1 to 256, default 64) and
``stream``. Streaming works for text-generation models on the Transformers and
llama.cpp runtimes. Images and audio for ``/predict`` are sent base64-encoded
and are limited to a few megabytes.

Runtimes
--------

Transformers, Sentence Transformers, llama.cpp (GGUF), IPXml (your own YAML or
REPY recipe over ONNX graphs), Faster Whisper, Kokoro, transcribe.cpp,
foreground masks and several audio.cpp families. The capabilities endpoint
lists the tasks each one accepts.

Private and gated repositories are not supported, and a compatibility check
can't guarantee that inference will succeed. You are responsible for following
each model's license.

Pricing
-------

.. list-table::
   :widths: 40 60
   :header-rows: 1

   * - Resource
     - Rate (USD)
   * - CPU
     - $0.000014 per vCPU-second
   * - Memory
     - $0.0000045 per GiB-second
   * - Hibernated compute
     - $0
   * - Hosting
     - First 10 per workspace included, then $0.05 each per rolling month
   * - New builds
     - First 20 per workspace per UTC day included, then $0.05 each

Initialization, resume and keep-alive time count as active compute. Check the
`Sparkboxes page <https://inferenceport.ai/sparkboxes.html>`__ for current
rates.

Data handling
-------------

Sparkboxes do **not** offer zero data retention: configuration is kept and
hibernation snapshots can hold leftover inference data. Read the
`privacy policy <https://inferenceport.ai/security.html#privacy>`__ before
sending sensitive data.
