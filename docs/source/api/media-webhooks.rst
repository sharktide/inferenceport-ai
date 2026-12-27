.. meta::
   :description: Signed media generation callbacks, signature verification and delivery retries.

Signed media webhooks
=====================

Media webhooks are available for supported JSON requests on the Pay-to-Go API (``/v1``). Availability depends on deployment of `Lightning PR #639 <https://github.com/sharktide/InferencePort-Lightning/pull/639>`__.

Add a ``webhook`` object to a JSON generation request. Use a public HTTPS endpoint on port 443 and a random secret (16–256 characters, e.g. Python's ``secrets.token_urlsafe(32)``). Keep the secret on your server. Use a separate secret for each receiving application.

.. code-block:: json

   {
     "model": "wan-fast",
     "prompt": "Ocean waves at dawn",
     "seconds": 8,
     "webhook": {
       "url": "https://example.com/events",
       "secret": "REPLACE_WITH_A_RANDOM_SECRET"
     }
   }


.. list-table:: Supported endpoints
   :header-rows: 1
   :widths: 50 50

   * - POST endpoint
     - Where to get the output
   * - /v1/videos
     - GET /v1/videos/{id} and /v1/videos/{id}/content
   * - /v1/3d/generations
     - GET /v1/3d/jobs/{id}
   * - Seed Audio on /v1/audio/generations, /v1/audio/dubbing and JSON /v1/audio/stem-separation
     - GET /v1/audio/jobs/{id}
   * - /v1/images/generations, /v1/videos/generations, /v1/audio/speech and other /v1/audio/generations
     - Original synchronous response. Match its X-InferencePort-Job header to data.job_id.

Job notifications contain a relative status_url. Fetch it promptly with your usual API credentials against the Lightning API origin. Retries do not extend asset retention. Synchronous notifications omit status_url. They report status only, so keep the original connection open for the output. Validation and billing rejections can occur before a job is accepted.

.. code-block:: json

   {"id":"evt_abc","type":"media.completed","data":{"job_id":"vid_123","kind":"video","status":"completed","status_url":"/v1/videos/vid_123"}}


Types are ``media.completed``, ``media.failed`` and ``media.unknown`` (no recoverable outcome after two hours, for example after a synchronous server crash). Check job status before resubmitting. Payloads exclude prompts, credentials, asset bytes and provider errors.

Verify every POST
-----------------

Read the exact raw body before JSON parsing. Verify the signature and timestamp, then durably deduplicate by the signed event ID and return 2xx quickly. Delivery can precede the submission response. The unsigned X-InferencePort-Delivery and X-InferencePort-Event headers mirror the body ID and type.

.. code-block:: python

   import hashlib
   import hmac
   import json
   import time
   
   def verify(headers, raw_body: bytes, secret: str):
       stamp = headers["X-InferencePort-Timestamp"]
       if not stamp.isascii() or not stamp.isdecimal() or abs(time.time() - int(stamp)) > 300:
           raise ValueError("Invalid or stale timestamp")
       digest = hmac.new(secret.encode(), stamp.encode() + b"." + raw_body, hashlib.sha256)
       if not hmac.compare_digest("sha256=" + digest.hexdigest(), headers["X-InferencePort-Signature"]):
           raise ValueError("Invalid signature")
       return json.loads(raw_body)


Lightning rechecks public DNS and pins the connection on every attempt. Redirects are never followed. Network failures, timeouts, HTTP 408/425/429 and 5xx retry after approximately 10, 30, 60, 120, 300, 900 and 1800 seconds. Other non-2xx responses stop delivery. Each retry uses the same event ID with a fresh timestamp and signature. After success or exhaustion Lightning deletes the outbox row and encrypted configuration.

