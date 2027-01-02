.. meta::
   :description: InferencePort Pay-to-Go API: credit-billed chat, images, video, audio and 3D with account, ledger and API key endpoints.

Pay-to-Go (P2G) API
===================

The Pay-to-Go API is the credit-billed, OpenAI-compatible API for applications
and production integrations. Each request is metered against your wallet
balance rather than plan quotas. See :doc:`../get-started/quickstart` for a
first request.

For signed completion and failure callbacks on supported media requests, see
:doc:`media-webhooks`.

Base URL
--------

.. code-block:: text

   https://api.inferenceport.ai/v1

Authentication
--------------

The P2G router resolves either a signed-in session token or an API key.
All requests require an ``Authorization: Bearer`` header.

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/me \
     -H "Authorization: Bearer YOUR_TOKEN"

Account
-------

``GET /v1/me``
~~~~~~~~~~~~~~

A signed-in session returns its wallet and usage summary. Every valid Lightning API
key can verify its identity and key metadata here. An API key also receives
``wallet`` (balance, paid and promotional credits) and ``usage_summary`` only if
it has the ``management`` capability; an organization key must additionally
have an active organization billing role with ``billing.read``. No Stripe
customer identifiers or deployment details are returned to API keys. The wallet
belongs to the key's own billing workspace, never a different workspace. If
these permissions are absent, the fields are omitted, not zero.

Example signed-in response:

.. code-block:: json

   {
     "identity": {
       "email": "user@example.com",
       "auth_type": "jwt",
       "user_id": "uuid-here"
     },
     "wallet": {
       "balance_credits": "42.5000",
       "total_purchased": "100.0000",
       "total_spent": "57.5000"
     },
     "usage_summary": {
       "text": { "total_tokens": 15000, "total_credits": "0.0113" },
       "image": { "total_images": 5, "total_credits": "0.1000" },
       "video": { "total_seconds": 30, "total_credits": "0.3000" },
       "audio": { "total_seconds": 60, "total_credits": "0.6000" }
     },
     "generated_at": "2026-06-13T12:00:00Z"
   }

``GET /v1/credits/ledger``
~~~~~~~~~~~~~~~~~~~~~~~~~~

Returns the latest credit ledger entries.

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/credits/ledger?limit=50 \
     -H "Authorization: Bearer YOUR_TOKEN"

Query parameters:

* ``limit`` — optional integer (default 50, max 500).

Response:

.. code-block:: json

   {
     "entries": [
       {
         "id": "uuid",
         "user_id": "uuid",
         "delta_credits": "-0.0113",
         "entry_type": "usage",
         "usage_kind": "text",
         "source": "v1_chat",
         "source_ref": "text:abc123",
         "unit_label": "tokens",
         "metadata": { "input_tokens": 100, "output_tokens": 50, "total_tokens": 150 },
         "created_at": "2026-06-13T12:00:00Z"
       }
     ]
   }

Model listing
--------------

``GET /v1/models``
~~~~~~~~~~~~~~~~~~

Returns the model catalog in OpenAI-compatible format. See :doc:`models`.

.. code-block:: text

   {
     "object": "list",
     "data": [ ... ]
   }

API key management
------------------

Creating or changing keys needs a signed-in session. Listing and revoking also
work with an API key that has the ``management`` scope, as does reading the
credit ledger. See :doc:`../get-started/authentication`.

``GET /v1/lightning-api-keys``
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Lists all API keys for the authenticated user.

.. code-block:: json

   {
     "items": [
       {
         "id": "uuid",
         "name": "My Production Key",
         "keyPrefix": "ipa_live_AbCdEf",
         "createdAt": "2026-01-01T00:00:00Z",
         "lastUsedAt": "2026-06-12T00:00:00Z",
         "expiresAt": null,
         "revokedAt": null,
         "isRevoked": false,
         "isExpired": false
       }
     ]
   }

``POST /v1/lightning-api-keys``
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Creates a new API key.

.. code-block:: bash

   curl -X POST https://api.inferenceport.ai/v1/lightning-api-keys \
     -H "Authorization: Bearer YOUR_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "name": "My Production Key",
       "expiresAt": "2027-01-01T00:00:00Z"
     }'

Request fields:

* ``name`` — required string (max 64 chars).
* ``expiresAt`` — optional ISO-8601 timestamp.

Response includes the ``rawKey`` — save it immediately as it is only shown
once:

.. code-block:: text

   {
     "apiKey": { ... },
     "rawKey": "ipa_live_AbCdEf123456..."
   }

``DELETE /v1/lightning-api-keys/{key_id}``
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Revokes an API key immediately.

.. code-block:: bash

   curl -X DELETE https://api.inferenceport.ai/v1/lightning-api-keys/uuid-here \
     -H "Authorization: Bearer YOUR_TOKEN"

Chat completions
----------------

``POST /v1/chat/completions``
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Credit-metered chat completions. The server checks wallet balance before
generating and charges credits based on actual token usage.

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/chat/completions \
     -H "Authorization: Bearer YOUR_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "messages": [
         { "role": "user", "content": "Give me a concise API summary." }
       ],
       "model": "lightning",
       "stream": false
     }'

Request fields:

* ``messages`` — required array of message objects.
* ``model`` — optional string. Defaults to ``lightning`` (the auto-router).
  Specify an override model ID to route to a specific configured provider.
* ``stream`` — optional boolean. When ``true``, the response is streamed as
  ``text/event-stream``.

Streaming behavior:

* The stream includes a ``payg-usage`` event (not a ``data:`` event) at the
  end with final credit charge details:

.. code-block:: text

   event: payg-usage
   data: {"payg_input_tokens": 50, "payg_output_tokens": 120, "payg_total_tokens": 170, "payg_credits_charged": 0.0001275}

Non-streaming response includes payg fields in the ``usage`` object:

.. code-block:: text

   {
     "id": "...",
     "object": "chat.completion",
     "choices": [ ... ],
     "usage": {
       "prompt_tokens": 50,
       "completion_tokens": 120,
       "total_tokens": 170,
       "payg_input_tokens": 50,
       "payg_output_tokens": 120,
       "payg_total_tokens": 170,
       "payg_credits_charged": 0.0001275
     }
   }

Image generation
----------------

``POST /v1/images/generations``
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Credit-metered image generation. Charges per image from your wallet.

.. code-block:: bash

   curl -X POST https://api.inferenceport.ai/v1/images/generations \
     -H "Authorization: Bearer YOUR_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "prompt": "A futuristic cityscape at night",
       "n": 1,
       "mode": "fantasy",
       "image_urls": []
     }'

Request fields:

* ``prompt`` — required string.
* ``n`` — optional integer (1–4). Number of images to generate. Default 1.
* ``mode`` — optional string. ``fantasy`` or ``realistic``.
* ``image_urls`` — optional array of up to 2 URLs or base64 data URIs for
  image-to-image conditioning.
* ``asset_format`` — optional final static image output format (images only). See
  :ref:`automatic-asset-conversion`.
* ``response_format`` — optional string. ``url`` returns links instead of
  ``b64_json``. See :doc:`media-links`.

Response:

.. code-block:: json

   {
     "created": 1718300000,
     "data": [
       {
         "b64_json": "/9j/4AAQ...",
         "mime_type": "image/jpeg"
       }
     ],
     "usage": {
       "payg_credits_charged": 0.02,
       "image_count": 1
     }
   }

Image editing
-------------

``POST /v1/images/edits`` edits an existing image. It accepts an OpenAI-style
multipart form (``prompt``, ``model``, ``image`` or ``image[]``, ``n`` up to 4)
or a JSON body with ``prompt``, ``model`` and ``images``. Both forms accept
``asset_format`` to override automatic image conversion.

.. _automatic-asset-conversion:

Automatic asset conversion
--------------------------

Asset conversion currently supports **static raster images only**. It applies
exclusively to ``POST /v1/images/generations`` and ``POST /v1/images/edits``.
Video, audio, 3D, text/chat, embeddings, and legacy ``/gen`` endpoints are not
supported by this feature. Native vector and animated images remain unchanged.

Set a default under **Console → Settings → Asset conversion → Automatic image conversion**
for your personal workspace or organization. The default applies to these image
endpoints when called with that workspace's API keys or session.
It is independent of asset storage and does not change generation pricing.
The default is ``original`` (no conversion).

Supported formats:

.. list-table::
   :header-rows: 1
   :widths: 20 25 55

   * - Value
     - MIME type
     - Behavior
   * - ``original``
     - Model-dependent
     - Keep the upstream file format.
   * - ``webp``
     - ``image/webp``
     - Lossy compression, supports transparency.
   * - ``avif``
     - ``image/avif``
     - Lossy compression, supports transparency.
   * - ``png``
     - ``image/png``
     - Lossless raster encoding, supports transparency.
   * - ``jpeg``
     - ``image/jpeg``
     - Lossy encoding; transparent pixels are composited on white.

For a single request, send ``asset_format`` in the JSON body or as a multipart
form field for edits. The override takes precedence over the workspace default.
An explicit model-native ``output_format`` takes precedence over the workspace
default when ``asset_format`` is omitted. SVG and GIF/animated outputs are not
converted, regardless of the setting. This is a post-processing step, not a
provider-specific generation parameter.

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/images/generations \
     -H "Authorization: Bearer YOUR_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{"prompt":"A mountain lake", "asset_format":"avif"}'

With conversion enabled, set ``response_format`` to ``url`` to return a
converted temporary asset URL instead of base64. For successful conversions,
``data[].mime_type`` describes the actual bytes and ``data[].conversion`` is
``{"status":"converted","format":"avif"}`` (format varies by request).
If Buckets automatic storage is enabled, the converted bytes and MIME type
are stored, and existing storage URL behavior applies.

To disable conversion for a single request, pass ``"asset_format":"original"``.
Invalid values return HTTP 400 before generation. Conversion is best-effort:
if encoding, download, size limits (16 MiB and 16 megapixels), or capacity
prevent conversion, the original image is returned with
``data[].conversion.status`` set to ``failed``. Original and skipped outputs
have no conversion status. Check the response MIME type and status before
assuming a particular output format. The conversion setting does not affect
legacy ``/gen`` routes, chat, video, audio, or 3D outputs.

Workspace settings API
~~~~~~~~~~~~~~~~~~~~~~

Signed-in sessions can read and update the current workspace image-only preference using
``GET /v1/asset-conversion`` and ``PUT /v1/asset-conversion``. For an organization,
send ``X-InferencePort-Org`` with its slug; the session must have permission to
manage organization policies. API keys cannot change workspace preferences.
Both routes return ``{"format":"webp"}`` (or the currently selected format).

.. code-block:: bash

   curl -X PUT https://api.inferenceport.ai/v1/asset-conversion \
     -H "Authorization: Bearer YOUR_SESSION_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"format":"webp"}'

Synchronous video generation
----------------------------

``POST /v1/videos/generations``
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

.. warning::
  The synchronous video generation endpoint is **deprecated**. Use the async endpoint
  for better performance and reliability, as synchronous requests will automatically cutoff
  generations running longer than 100 seconds. See the :doc:`video-async-api` section for more details.

Credit-metered video generation. Charges per second of video from your wallet.

.. code-block:: bash

   curl -X POST https://api.inferenceport.ai/v1/videos/generations \
     -H "Authorization: Bearer YOUR_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "prompt": "Time-lapse of a flower blooming",
       "ratio": "3:2",
       "mode": "normal",
       "duration": 5,
       "image_urls": []
     }'

Request fields:

* ``prompt`` — required string.
* ``ratio`` — optional string. ``3:2`` (default), ``2:3``, or ``1:1``.
* ``mode`` — optional string. ``normal`` (default) or ``fun``.
* ``duration`` — optional integer. Seconds, clamped to 1–10. Default 5.
* ``image_urls`` — optional array of up to 2 URLs or base64 data URIs.

Response is raw ``video/mp4`` bytes with credit charge headers. With
``"response_format": "url"`` it is JSON with a :doc:`link <media-links>`:

.. list-table::
   :widths: 30 70
   :header-rows: 1

   * - Header
     - Value
   * - ``X-Payg-Credits-Charged``
     - Decimal credits charged for this request (e.g. ``0.05``)
   * - ``X-Payg-Units``
     - Duration in seconds (e.g. ``5``)
   * - ``X-Payg-Unit-Label``
     - Always ``seconds``

Audio generation
----------------

``POST /v1/audio/generations``
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Credit-metered audio/sound-effect generation. Charges per second of audio from
your wallet.

.. code-block:: bash

   curl -X POST https://api.inferenceport.ai/v1/audio/generations \
     -H "Authorization: Bearer YOUR_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "prompt": "Gentle rain and thunder",
       "duration_seconds": 10
     }'

Request fields:

* ``prompt`` — required string.
* ``duration_seconds`` — optional integer. Clamped to 1–90. Default depends on
  server configuration (typically 10).

Response is raw ``audio/mpeg`` bytes with credit charge headers. With
``"response_format": "url"`` it is JSON with a :doc:`link <media-links>`:

.. list-table::
   :widths: 30 70
   :header-rows: 1

   * - Header
     - Value
   * - ``X-Payg-Credits-Charged``
     - Decimal credits charged for this request (e.g. ``0.10``)
   * - ``X-Payg-Units``
     - Duration in seconds (e.g. ``10``)
   * - ``X-Payg-Unit-Label``
     - Always ``seconds``

Other audio endpoints
~~~~~~~~~~~~~~~~~~~~~

Speech, transcription, voice conversion, stem separation and dubbing are in the
:doc:`audio`.

Embeddings
----------

``POST /v1/embeddings`` is an OpenAI-compatible text embedding endpoint billed per input token (models from 0.01 to 0.20
credits per million tokens). It accepts ``model``, ``input``, ``encoding_format`` and ``dimensions`` and returns the credits
charged in ``usage.payg_credits_charged`` and the ``X-Payg-*`` headers. See :doc:`embeddings-api` for the full reference and
the model list.

Realtime
--------

``WS /v1/realtime?model=...`` opens a live voice or transcription session using the OpenAI Realtime protocol. Token models
(``gpt-realtime-2.1``, ``gpt-realtime-2.1-mini``) are billed after every response; transcription models
(``gpt-live-transcribe``, ``scribe-v2-realtime``, ``mai-transcribe-2-streaming``) are billed per second of streamed audio.
Sessions need at least 0.25 credits to start and close with ``4402`` when the balance runs out. See :doc:`realtime-api`.

3D generation
-------------

3D generation uses an **asynchronous job model** by default. Submitting a
request returns a ``job_id`` immediately (HTTP 202); you then poll
``GET /v1/3d/jobs/{job_id}`` until the job reaches ``completed`` or
``failed`` status.

Credits are charged at submission time and refunded automatically if the job
fails.

.. note::

   A **legacy synchronous mode** is available via ``?sync=true`` for existing
   integrations. It blocks until completion and returns the same response shape
   as before. It is not recommended for production use because 3D generation can
   take several minutes and may cause HTTP timeouts on slow connections.

Queueing and wait times
~~~~~~~~~~~~~~~~~~~~~~~

GPU capacity is shared, so a job can wait in a queue before it starts. Poll the
job you have instead of submitting it again, because each submission is charged.
Some models can wait up to 25 minutes, queueing included, before the job fails
and is refunded.

With ``?sync=true``, IP3D and some other models can answer ``202`` with a
``job_id`` and ``poll_url`` when the job outlasts the request. The job is still
running, so poll it.

``POST /v1/3d/generations``
~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Submit a 3D generation job. Returns ``202 Accepted`` in async mode (default)
or ``200 OK`` in sync mode.

.. code-block:: bash

   # Async (recommended)
   curl -X POST https://api.inferenceport.ai/v1/3d/generations \
     -H "Authorization: Bearer YOUR_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "model": "tripoSR",
       "image_urls": ["https://example.com/object.jpg"]
     }'

   # Legacy sync
   curl -X POST "https://api.inferenceport.ai/v1/3d/generations?sync=true" \
     -H "Authorization: Bearer YOUR_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "model": "tripoSR",
       "prompt": "A wooden chair",
       "image_urls": ["https://example.com/chair.jpg"]
     }'

Query parameters:

* ``sync`` — optional boolean (default ``false``). Set ``true`` to use legacy
  blocking behaviour.

Request body fields:

* ``model`` — required string, such as ``ip3d-v1.0``, ``tripoSR``, ``sf3d``,
  ``trellis2`` or ``asset-harvester``. ``GET /v1/3d/models`` lists every 3D model.
* ``image_urls`` — array of URLs or base64 data URIs; required for image-only models.
  The first element is used by single-image models. Seed3D, Meshy and Tripo accept
  multiple views. Image input is optional for supported text-to-3D requests.
* ``prompt`` — text input for text-capable models, including Meshy, Tripo and IP3D.
  Required by IP3D. Not used by TripoSR or Seed3D.
* ``resolution`` — optional quality tier. Trellis 2 takes ``low``, ``medium`` or
  ``high`` (default ``low``). For IP3D, see below.
* ``response_format`` — optional. ``url`` returns file links instead of base64,
  and works on the job request too. See :doc:`media-links`.

Async response (HTTP 202):

.. code-block:: json

   {
     "job_id": "a3f1c2e4b5d6...",
     "status": "pending",
     "created_at": 1718300000.0,
     "poll_url": "/v1/3d/jobs/a3f1c2e4b5d6...",
     "usage": {
       "payg_credits_charged": 0.07, // Varies by model and resolution
       "model_count": 1
     }
   }

Sync response (HTTP 200, ``?sync=true`` only):

.. code-block:: json

   {
     "created": 1718300000,
     "data": [ { "model_glb_b64_bytes": "<BASE64>" } ],
     "usage": {
       "payg_credits_charged": 0.07, // Varies by model and resolution
       "model_count": 1
     }
   }

IP3D v1.0 (``ip3d-v1.0``, ``ip3d-v1.0-pro``)
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

IP3D is InferencePort's own 3D generation system. Give it a few words, plus
reference images if you have them, and get back a textured GLB. It plans each
object and checks its own design against your request before building it in 3D:

* It fills in what you leave out, such as shape, materials and color, and keeps
  the details you give.
* It scores its own design, and tries again with a correction when the design
  falls short.

The two models differ in how many angles they design:

* ``ip3d-v1.0`` (alias ``ip3d``) designs one angle and builds from it.
* ``ip3d-v1.0-pro`` (alias ``ip3d-pro``) also designs the back, left and right,
  drops any angle that does not match the front, and builds from the rest.

Request fields:

* ``prompt`` — required, up to 2,000 characters.
* ``image_urls`` — optional, up to four reference images as URLs or base64 data
  URIs. Each must be PNG or JPEG, at least 256 pixels on each side, at most
  10 MiB and 40 million pixels.
* ``resolution`` — optional quality tier: ``low``, ``medium`` (default) or
  ``high`` on ``ip3d-v1.0``; ``medium``, ``high`` (default) or ``ultra`` on
  ``ip3d-v1.0-pro``.
* ``n`` must be 1, and ``output_format`` is ``glb`` only.

.. list-table::
   :widths: 50 25 25
   :header-rows: 1

   * - ``resolution``
     - ``ip3d-v1.0``
     - ``ip3d-v1.0-pro``
   * - ``low``
     - $0.45
     - Not available
   * - ``medium``
     - $0.49 (default)
     - $1.09
   * - ``high``
     - $0.59
     - $1.29 (default)
   * - ``ultra``
     - Not available
     - $3.09

Each reference image adds $0.03 on either model.

IP3D returns its best attempt. If the design still falls short after the
correction, it is built and charged as usual, and ``pipeline`` records its review
score. When a step is busy or fails, IP3D retries or takes another route where it
can, in the same job and at the same price.

A job can still fail, for example when the content is refused or no image or
model can be built, and a failed job is refunded. A Pro job that is still
generating after 13.5 minutes fails and is refunded.

.. code-block:: json

   {
     "model": "ip3d-v1.0-pro",
     "prompt": "A compact wooden desk lamp with a brass shade",
     "resolution": "high"
   }

Besides ``model_glb_b64_bytes``, a completed IP3D result has
``reference_image_urls``, temporary links to the images it built from (kept for
48 hours), and ``pipeline``, which records the quality tier, the views used and
the image review score.

Seed3D 3.0 (``seed3d-3.0``)
^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Seed3D produces GLB geometry from one to six static JPEG or PNG images. Each
image must be 300–6000 pixels per side, with width/height between 0.4 and 2.5,
and at most 30 MiB. Use HTTPS URLs or base64 data URIs. Set ``n`` to 1;
``prompt`` is not supported.

.. list-table::
   :header-rows: 1
   :widths: 28 72

   * - Parameter
     - Accepted values
   * - ``image_roles``
     - Array parallel to ``image_urls``: ``front``, ``back``, ``left``,
       ``right``, ``top``, ``bottom``. Roles are unique and exactly one
       must be ``front``. A single image defaults to ``front``; multiple
       images require roles.
   * - ``geometry_quality``
     - ``low``, ``medium`` (default), ``high``, ``xhigh``, ``ultra``.
   * - ``geometry_detail``
     - ``smooth`` or ``micro``, optional and valid only for
       ``high``, ``xhigh`` or ``ultra``.
   * - ``face_count``
     - Optional integer target; actual mesh count can differ. See ranges below.
   * - ``texture``
     - Boolean, default ``true``. Set ``false`` for geometry only.
   * - ``texture_size``
     - 4096 (default) or 8192; omit when ``texture`` is false.
   * - ``output_format``
     - ``glb`` only.

.. list-table::
   :header-rows: 1

   * - Geometry quality
     - Allowed face_count
   * - low
     - 10,000–500,000
   * - medium
     - 30,000–1,000,000
   * - high
     - 30,000–2,000,000
   * - xhigh
     - 1,500,000–2,500,000
   * - ultra
     - 2,000,000–3,500,000

View orientation
""""""""""""""""

Assign roles based on the camera position relative to the front view, not the
subject's own left or right. With the subject facing the front camera,
move the camera left around the stationary subject for ``left`` (the nose
points toward the image's right edge). Moving right produces the opposite
profile. ``back`` is the rear view; ``top`` and ``bottom`` look down
and up respectively. See the upstream
`multi-view guide <https://runware.ai/docs/models/bytedance-seed3d-3-0/guides/multi-view-images>`__
for additional illustrations.

Pricing is a base rate for the geometry quality plus a texture add-on:

.. list-table::
   :widths: 60 40
   :header-rows: 1

   * - Geometry quality
     - Base price
   * - ``low``
     - $0.168
   * - ``medium`` (default)
     - $0.216
   * - ``high``
     - $0.408
   * - ``xhigh``
     - $0.504
   * - ``ultra``
     - $2.184

.. list-table::
   :widths: 60 40
   :header-rows: 1

   * - Texture
     - Add-on
   * - None (``texture: false``)
     - $0.00
   * - 4096 (default)
     - $0.288
   * - 8192
     - $0.432

For example, the default ``medium`` request with a 4096 texture costs $0.504.

Example high-detail geometry-only request:

.. code-block:: json

   {
     "model": "seed3d-3.0",
     "image_urls": ["https://example.com/front.jpg", "https://example.com/left.jpg"],
     "image_roles": ["front", "left"],
     "geometry_quality": "xhigh",
     "geometry_detail": "micro",
     "face_count": 2500000,
     "texture": false
   }

Meshy 7.5 (``meshy-7.5``)
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

Provide either a prompt (up to 800 characters) or one to four JPEG/PNG
images of the same object, front view first. Images must be at least 32 pixels
on each side, no larger than 20,000,000 bytes and at most 178,956,970 pixels
in area. Use ``n: 1`` and GLB output. Optional parameters include:

* ``texture`` (default true), ``geometry_resolution`` (standard, 2K, 4K),
  ``image_enhancement`` (image input only) and ``remesh``.
* ``texture_size`` (2048, 4096, 8192), ``texture_model``, ``texture_prompt``,
  ``pbr`` and ``reference_image_urls`` apply only with textures enabled.
* ``topology``, ``poly_count`` and ``decimation`` require ``remesh: true``;
  do not combine ``poly_count`` with ``decimation``.

Pricing is $0.80 for the untextured mesh, plus these add-ons:

.. list-table::
   :widths: 60 40
   :header-rows: 1

   * - Option
     - Add-on
   * - No texture (``texture: false``)
     - $0.00
   * - 2048 (default) or 4096 texture
     - $0.40
   * - 8192 texture
     - $0.60
   * - ``geometry_resolution`` ``standard`` (default)
     - $0.00
   * - ``geometry_resolution`` ``2K`` or ``4K``
     - $0.20

A default textured request therefore costs $1.20.

Tripo (``tripo-h3.5``, ``tripo-p2``, ``tripo-v3.1``)
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

H3.5 is for detailed assets; P2 builds low-poly, game-ready meshes. Provide
either a prompt (up to 1,024 characters) or one to four images of the same
object, in the order front, left, back, right (see :ref:`tripo-views`). Images
must be PNG, JPEG or
WebP, at most 20 MiB and at least 32 pixels on each side. Use ``n: 1`` and GLB
output. Optional parameters for both models:

* ``texture`` (default true), ``texture_quality`` (``fast``, ``standard``,
  ``detailed``, ``extreme``) and ``pbr``.
* ``face_count``: 48 to 50,000 on P2. On H3.5, 1,000 to 2,000,000, or up to
  5,000,000 with ``geometry_quality: "detailed"``. Without it, detailed geometry
  can return almost 5 million faces.
* ``negative_prompt`` (with a prompt only), ``seed``, ``auto_size`` and
  ``orientation`` (``default``, ``align_image``).
* ``texture_alignment`` (``original_image``, ``geometry``; image input only),
  ``remove_lighting`` and ``image_auto_fix`` (exactly one image).

H3.5 also accepts ``geometry_quality`` (``standard``, ``detailed``),
``compress`` and ``generate_parts``, which returns an untextured model split
into parts. P2's quad output is not available through this endpoint.

.. list-table::
   :widths: 50 25 25
   :header-rows: 1

   * - Texture
     - H3.5
     - P2
   * - None (``texture: false``)
     - $0.30
     - $1.00
   * - ``fast`` or ``standard`` (default)
     - $0.40
     - $1.10
   * - ``detailed``
     - $0.50
     - $1.20
   * - ``extreme``
     - $0.60
     - $1.30

On H3.5, detailed geometry adds $0.15 and ``generate_parts`` adds $0.30.

Tripo 3D v3.1 (``tripo-v3.1``) takes the same prompt or images, with these
differences: prompts need at least 2 characters, images at least 128 pixels on
each side, ``texture_quality`` is ``standard`` or ``detailed``, ``face_count``
is 500 to 20,000, and ``remove_lighting`` and ``compress`` are not available.
It also accepts ``geometry_quality``, ``generate_parts`` and
``smart_low_poly``. Its GLB files use meshopt compression by default, so your
viewer needs a meshopt decoder.

.. list-table::
   :widths: 50 25 25
   :header-rows: 1

   * - v3.1 texture
     - From a prompt
     - From images
   * - None (``texture: false``)
     - $0.10
     - $0.20
   * - ``standard`` (default)
     - $0.20
     - $0.30
   * - ``detailed``
     - $0.30
     - $0.40

On v3.1, detailed geometry adds $0.20, ``smart_low_poly`` $0.10 and
``generate_parts`` $0.20.

.. _tripo-views:

Tripo view order and orientation
""""""""""""""""""""""""""""""""""

In the ``left`` view, the subject faces the **left** edge of the image; in the
``right`` view, the right edge. **This is the opposite of Seed3D**, so swap the
two side images if you reuse a Seed3D set. See the upstream
`H3.5 guide <https://runware.ai/docs/models/tripo-v3-5/guides/generating-3d>`__.

``image_roles`` is optional: an array parallel to ``image_urls`` naming each
view (``front``, ``left``, ``back``, ``right``), so you can list them in any
order. A view cannot be skipped, because Tripo reads them by position: two
images are ``front`` and ``left``, and three are ``front``, ``left`` and
``back``. Any other set returns HTTP 400 before you are charged.

With ``orientation`` left at ``default``, a Tripo model faces **+X** in the GLB.
Other models may face a different axis, so rotate it if you place their outputs
side by side.

.. code-block:: json

   {
     "model": "tripo-h3.5",
     "prompt": "A compact wooden desk lamp with a brass shade",
     "texture_quality": "detailed"
   }

Reference preparation for sculptures and 3D printing
^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^

* Start from a sharp, well-lit picture with an unobstructed silhouette and
  a simple background. Keep ears, paws, tail and other intended features
  inside the frame.
* When using multiple views, keep the pose, scale and proportions consistent.
  Choose video frames only if the subject's pose is unchanged.
* For fine animal fur or whiskers, try a clean, neutral clay-render reference
  that preserves the likeness; photographic highlights and tiny isolated
  strands may produce unwanted ridges or holes. This is a technique to test,
  not a guarantee of accurate reconstruction.
* Compare inexpensive low-tier geometry first, then use a higher tier for
  the final surface. For a single-material print, disable texture.
* Inspect the generated mesh in a slicer or mesh editor for watertightness,
  non-manifold edges, self-intersections, minimum feature thickness and
  intended print scale. Generative reconstruction estimates unseen surfaces;
  even a detailed GLB is not automatically print-ready.

3D pricing
^^^^^^^^^^

.. list-table::
   :widths: 25 35 20 20
   :header-rows: 1

   * - Provider
     - Model
     - Price (per Gen)
     - ID
   * - InferencePort
     - IP3D v1.0
     - From $0.45
     - ``ip3d-v1.0``
   * - InferencePort
     - IP3D v1.0 Pro
     - From $1.09
     - ``ip3d-v1.0-pro``
   * - Nvidia
     - Asset Harvester
     - $0.25
     - ``asset-harvester``
   * - Stability AI
     - TripoSR
     - $0.07
     - ``tripoSR``
   * - Stability AI
     - SF3D
     - $0.07
     - ``sf3d``
   * - Microsoft
     - Trellis 2 Low Res
     - $0.24
     - ``trellis2``
   * - Microsoft
     - Trellis 2 Medium Res
     - $0.29
     - ``trellis2``
   * - Microsoft
     - Trellis 2 High Res
     - $0.35
     - ``trellis2``
   * - Meshy
     - Meshy 7.5
     - From $0.80
     - ``meshy-7.5``
   * - ByteDance
     - Seed3D 3.0
     - From $0.168
     - ``seed3d-3.0``
   * - Tripo
     - Tripo H3.5
     - From $0.30
     - ``tripo-h3.5``
   * - Tripo
     - Tripo P2
     - From $1.00
     - ``tripo-p2``
   * - Tripo
     - Tripo 3D v3.1
     - From $0.10
     - ``tripo-v3.1``

.. note::
    When using Trellis 2, to set the resolution, pass the ``resolution`` parameter in the request body with one of the following values: "low", "medium", or "high". If not specified, the default resolution is "low".

``GET /v1/3d/jobs/{job_id}``
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Poll the status of an async 3D job. Returns HTTP 202 while the job is still
running and HTTP 200 once it has completed or failed.

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/3d/jobs/a3f1c2e4b5d6... \
     -H "Authorization: Bearer YOUR_TOKEN"

Completed models arrive as base64 by default, which can be very large. Add
``?response_format=url`` to get :doc:`links <media-links>` instead.

Possible ``status`` values:

.. list-table::
   :widths: 20 80
   :header-rows: 1

   * - Status
     - Meaning
   * - ``pending``
     - Job queued, not yet started.
   * - ``processing``
     - Generation is underway. See :ref:`progress fields <3d-progress>`.
   * - ``completed``
     - Generation finished. ``data`` field contains the model output.
   * - ``failed``
     - Generation failed. ``error`` field contains a human-readable reason.
       Check the refund fields; settlement can still be pending or unknown.

Response while pending or processing (HTTP 202):

.. code-block:: json

   {
     "job_id": "a3f1c2e4b5d6...",
     "status": "processing",
     "model": "tripoSR",
     "created_at": 1718300000.0,
     "completed_at": null,
     "usage": { "payg_credits_charged": 0.07, "model_count": 1 } // Price varies by model and resolution
   }

.. _3d-progress:

A pending or processing response can also carry:

* ``updated_at`` — Unix time when the model last confirmed it was still working.
  Not every model reports it.
* ``progress`` — percentage from 0 to 100, only when the model provides one.

There is no estimated time. An ``updated_at`` that keeps advancing means the job
is slow, not stuck.

Response on completion (HTTP 200):

.. code-block:: json

   {
     "job_id": "a3f1c2e4b5d6...",
     "status": "completed",
     "model": "tripoSR",
     "created_at": 1718300000.0,
     "completed_at": 1718300312.5,
     "usage": { "payg_credits_charged": 0.07, "model_count": 1 }, // Price varies by model and resolution
     "data": [
       { "model_glb_b64_bytes": "<BASE64_ENCODED_GLB>" }
     ]
   }

Response on failure (HTTP 200):

.. code-block:: json

   {
     "job_id": "a3f1c2e4b5d6...",
     "status": "failed",
     "model": "tripoSR",
     "created_at": 1718300000.0,
     "completed_at": 1718300045.1,
     "usage": {
       "payg_credits_charged": 0.07,
       "model_count": 1,
       "refunded": true,
       "payg_credits_refunded": 0.07,
       "payg_credits_net_charged": 0.0
     },
     "refunded": true,
     "error": "TripoSR generation failed",
     "error_code": "provider_error"
   }

The original ``usage.payg_credits_charged`` remains the gross submission
charge for compatibility. ``usage.payg_credits_refunded`` is the confirmed
refund, and ``usage.payg_credits_net_charged`` is the net amount.
On failure, ``refunded`` is true only when a refund has been recorded; null
means the refund outcome is not yet known (including older job snapshots).
Check the ledger if the outcome is unknown. Error codes are safe categories:
``output_too_large``, ``invalid_image``, ``invalid_request``, ``moderation``,
``timeout``, ``provider_unavailable`` and ``provider_error``. Interrupted jobs
may also report a billing reconciliation outcome. Provider payloads, signed URLs
and credentials are never returned as error text.

``output_too_large`` means the model was generated but its file is over
**256 MiB**, so it was not delivered. Lower ``face_count`` or the quality
setting, because the same request is likely to fail again.

**Recommended polling interval**: 4–10 seconds. Most jobs complete within
1–5 minutes depending on model and server load. Some models and high quality
tiers can take longer.

**How long jobs are kept**: a finished job, completed or failed, can be read for
one hour (five minutes for ``sam-3d-objects``). After that the request returns
``404``, so download the file within the hour. You can also read the job with
``?response_format=url`` and keep the :doc:`links <media-links>`, which last
longer, or turn on :ref:`asset storage <asset-storage>` for files up to 64 MiB.

**Full async workflow example** (Python):

.. code-block:: python

   import base64, time, httpx

   TOKEN = "YOUR_TOKEN"
   BASE  = "https://api.inferenceport.ai/v1"
   HEADERS = {"Authorization": f"Bearer {TOKEN}"}

   # 1. Submit
   r = httpx.post(f"{BASE}/3d/generations", headers=HEADERS, json={
       "model": "tripoSR",
       "image_urls": ["https://example.com/object.jpg"],
   })
   r.raise_for_status()
   job_id = r.json()["job_id"]

   # 2. Poll
   while True:
       r = httpx.get(f"{BASE}/3d/jobs/{job_id}", headers=HEADERS)
       r.raise_for_status()
       body = r.json()
       if body["status"] == "completed":
           glb_bytes = base64.b64decode(body["data"][0]["model_glb_b64_bytes"])
           break
       if body["status"] == "failed":
           raise RuntimeError(body["error"])
       time.sleep(5)

Output fields in ``data[]``:

* ``model_glb_b64_bytes`` — Base64-encoded GLB bytes. Present for every model
  except Asset Harvester.
* ``model_ply_b64_bytes`` — Base64-encoded PLY (Gaussian Splat) bytes.
  Present when ``model`` is ``"asset-harvester"``.
* ``orbit_video_b64_bytes`` — Base64-encoded MP4 showing a 360° orbit.
  Present when ``model`` is ``"asset-harvester"``.

.. note::

   All ``_b64_bytes`` fields contain Base64-encoded raw bytes. Decode them
   with ``base64.b64decode()`` (Python) or ``Buffer.from(str, 'base64')``
   (Node.js) to obtain the file content.

.. note::

   The 3D generation endpoint is currently in early access and may be subject
   to change. Contact support if you're interested in using or providing
   feedback on this feature.

Pricing
-------

P2G pricing is credit-based. The rates vary by model, resolution, length, and generation type.

Current rates are in ``GET /v1/models`` and the `model marketplace <https://inferenceport.ai/marketplace.html>`__.

Embeddings are billed per million input tokens, realtime conversations per million text/audio/image tokens, and realtime
transcription per second of streamed audio; each model's rates are in ``GET /v1/embeddings/models`` and
``GET /v1/realtime/models`` (and in the ``/v1/models`` catalog).

A minimum balance, currently $0.50, is required before text generation is allowed.

Rate limits
-----------

P2G requests are rate-limited per identity at 120 requests per minute by
default. Exceeding the limit returns HTTP 429.

Error codes
-----------

In addition to the common status codes, the P2G API returns:

* ``202`` — Job accepted (async 3D generation). Poll ``/v1/3d/jobs/{job_id}``
  for results.
* ``402`` — Insufficient credits. The wallet balance is below the minimum
  required for the operation. Check ``/v1/me`` for your current balance and
  purchase more credits from the console.
* ``402`` (text) — At least the minimum balance, currently $0.50, is
  required for text generation.
* ``402`` (realtime) — A realtime session needs at least 0.25 credits to start; an open session closes with WebSocket code
  ``4402`` when the balance is used up (:doc:`realtime-api`).
* ``404`` — Job not found (``GET /v1/3d/jobs/{job_id}``), or unknown embedding / realtime model.
* ``504`` — Sync 3D request timed out. Use async mode instead. Some models,
  IP3D included, answer ``202`` with a ``poll_url`` instead.

Decision models
---------------

``POST /v1/systemone`` answers typed questions with probabilities. Discover
models at ``GET /v1/decision/models`` and see :doc:`decision-api` for request
examples and limits.
