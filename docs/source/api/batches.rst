.. meta::
   :description: Run large chat, embedding and response jobs asynchronously with the OpenAI-compatible InferencePort Files and Batches API, with polling or signed webhooks.

Files and batches
=================

Upload a file of requests, run it asynchronously and download the results. The
endpoints match the OpenAI Files and Batches API, so the OpenAI SDK works.
Batch support is per model: only models that declare a batch rate accept jobs.

Run a batch
-----------

Each line of the input file is one request. A file uses one model and one
endpoint, with unique ``custom_id`` values and no streaming.

.. code-block:: python

   import json
   import os
   import time
   from openai import OpenAI

   client = OpenAI(
       api_key=os.environ["IP_API_KEY"],
       base_url="https://api.inferenceport.ai/v1",
   )
   endpoint = "/v1/chat/completions"
   rows = [
       {"custom_id": str(i), "method": "POST", "url": endpoint,
        "body": {"model": os.environ["BATCH_MODEL"],
                 "messages": [{"role": "user", "content": prompt}]}}
       for i, prompt in enumerate(["Name a planet", "Name a moon"])
   ]
   data = "".join(json.dumps(row) + "\n" for row in rows).encode()

   upload = client.files.create(file=("requests.jsonl", data), purpose="batch")
   job = client.batches.create(
       input_file_id=upload.id, endpoint=endpoint, completion_window="24h"
   )
   while job.status in ("validating", "in_progress", "finalizing", "cancelling"):
       time.sleep(10)
       job = client.batches.retrieve(job.id)

   for file_id in (job.output_file_id, job.error_file_id):
       if file_id:
           print(client.files.content(file_id).text)

Supported endpoints are ``/v1/chat/completions``, ``/v1/embeddings`` and
``/v1/responses``, depending on the model. Use a catalog model ID or catalog
alias in the file; workspace aliases don't apply to batches.

Limits
------

.. list-table::
   :widths: 55 45

   * - Upload size
     - 200 MB per file, 16 MB per line
   * - Requests per file
     - 50,000
   * - Active jobs per account or organization
     - 10
   * - Stored files
     - 500 files, 1 GB of new uploads
   * - File retention
     - 30 days by default (1 hour to 30 days)
   * - Rate limits
     - 600 reads and 120 writes per minute

Webhooks
--------

Polling always works. To also be notified, add a webhook when you create the
job:

.. code-block:: python

   client.batches.create(
       input_file_id=upload.id,
       endpoint=endpoint,
       completion_window="24h",
       extra_body={"webhook": {
           "url": "https://example.com/hooks/batches",
           "secret": os.environ["WEBHOOK_SECRET"],  # 16 to 256 characters
       }},
   )

The URL must be public HTTPS on port 443. Events are ``batch.completed``,
``batch.failed``, ``batch.cancelled`` and ``batch.expired``. Each delivery
carries ``X-InferencePort-Timestamp`` and ``X-InferencePort-Signature``, an
HMAC-SHA256 of ``<timestamp>.<raw body>``:

.. code-block:: python

   import hashlib
   import hmac

   def verify(secret: str, timestamp: str, signature: str, body: bytes) -> bool:
       expected = "sha256=" + hmac.new(
           secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256
       ).hexdigest()
       return hmac.compare_digest(expected, signature)

Reject old timestamps and de-duplicate on ``X-InferencePort-Delivery``:
delivery is at least once. Failed deliveries are retried for up to eight
attempts. See them with
``GET /v1/batches/{id}/webhook/deliveries`` and retry a failed one with
``POST …/deliveries/{event_id}/redeliver``.

Billing and storage
-------------------

Credits are reserved when the job is submitted and settled per successful
line. Batch processing stores your requests and results, so it does not offer
zero data retention.
