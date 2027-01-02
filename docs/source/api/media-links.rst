.. meta::
   :description: Get links instead of base64 or binary media from the InferencePort API with response_format url, and save generated images, video, audio and 3D files to your own bucket with asset storage.

Media links and asset storage
=============================

Generated media can be large. A detailed 3D file or a video sent as base64 or
raw bytes has to fit in your client's memory. Send ``"response_format": "url"``
to get links instead, and turn on :ref:`asset storage <asset-storage>` to keep
a copy in your own bucket.

Without ``response_format: "url"``, each endpoint answers in its usual format,
which is described on its own page.

Get links instead of bytes
--------------------------

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/images/generations \
     -H "Authorization: Bearer $IP_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{"prompt": "A mountain lake", "response_format": "url"}'

Every linked file has the same three fields:

.. list-table::
   :header-rows: 1
   :widths: 20 80

   * - Field
     - Meaning
   * - ``url``
     - Where to download the file. No API key is needed.
   * - ``mime_type``
     - The file's type, such as ``image/png`` or ``model/gltf-binary``. It can
       be ``null`` when a provider's own link is passed through.
   * - ``expires_at``
     - Unix time when the link stops working, or ``null`` if it doesn't expire
       or the lifetime isn't set by InferencePort.

The reply is JSON with the files in ``data``:

.. code-block:: json

   {
     "created": 1798660000,
     "data": [
       {
         "url": "https://api.inferenceport.ai/asset-cdn/assets/<id>",
         "mime_type": "image/png",
         "expires_at": 1798832800
       }
     ],
     "usage": { "payg_credits_charged": 0.02, "image_count": 1 }
   }

How to ask, by endpoint
~~~~~~~~~~~~~~~~~~~~~~~

The same option works on the Pay-to-Go (``/v1``) and Generation (``/gen``) APIs.

.. list-table::
   :header-rows: 1
   :widths: 38 62

   * - Endpoint
     - What you send and get
   * - Image generations and edits
     - ``response_format`` in the JSON body or form. Links replace
       ``b64_json`` in ``data``.
   * - Synchronous video
     - ``response_format`` in the JSON body. You get JSON instead of the MP4.
   * - Video jobs (``/videos``)
     - Send it when you create the job, or add ``?response_format=url`` to the
       status request. A completed job gains ``data``.
   * - Speech, voice, music and sound effects
     - ``response_format`` in the JSON body or form. You get JSON instead of
       audio bytes, and ``data`` instead of ``audio_base64``. See
       :ref:`audio codecs <media-links-audio>`.
   * - 3D (``/3d/generations`` and ``/3d/jobs``)
     - Send it when you submit, or add ``?response_format=url`` to the job
       request. Base64 fields are replaced by links.
   * - Seed Audio jobs
     - Results are already links. ``url`` also lists them in ``data``.

On the Generation API, ``GET`` routes such as ``/gen/image/{prompt}`` take
``response_format=url`` as a query parameter. Transcription is not affected: its
``response_format`` chooses a text format.

.. _media-links-audio:

Audio codecs
~~~~~~~~~~~~

On audio endpoints ``response_format`` also names the codec. When you set it to
``url``, you get the model's default codec. To choose another one that the model
supports, send it as ``output_format``:

.. code-block:: json

   {
     "model": "openai-tts-1",
     "input": "Your order has shipped.",
     "response_format": "url",
     "output_format": "wav"
   }

3D files
~~~~~~~~

The main file's link is in ``url`` and in ``model_glb_url`` or
``model_ply_url``. A splat model's preview video is in ``orbit_video_url``, with
its details in ``orbit_video``.

.. code-block:: bash

   curl "https://api.inferenceport.ai/v1/3d/jobs/<job_id>?response_format=url" \
     -H "Authorization: Bearer $IP_API_KEY"

.. code-block:: json

   {
     "job_id": "<job_id>",
     "status": "completed",
     "data": [
       {
         "url": "https://api.inferenceport.ai/asset-cdn/glb/<id>",
         "model_glb_url": "https://api.inferenceport.ai/asset-cdn/glb/<id>",
         "mime_type": "model/gltf-binary",
         "expires_at": 1798832800
       }
     ]
   }

How long links last
~~~~~~~~~~~~~~~~~~~

If asset storage saved a copy, ``url`` points to that copy. Otherwise it is a
temporary link:

.. list-table::
   :header-rows: 1
   :widths: 40 60

   * - Output
     - Temporary link lasts
   * - Images and 3D files
     - 48 hours
   * - Video and audio
     - 24 hours

.. warning::

   Temporary links are not signed and need no API key. Anyone who has one can
   open the file until it expires. Share them only with people who may see the
   output, and keep them out of public logs.

Download files you want to keep before the link expires. A finished 3D job is
forgotten after one hour, before its files expire, so save the links when you
first read them.

If a link can't be made, a synchronous request returns the bytes as usual, so a
paid result isn't lost. A 3D job status request returns ``503``; try it again.

.. _asset-storage:

Asset storage
-------------

Asset storage saves a copy of generated images, video, audio and 3D files to
one of your :doc:`Buckets <buckets>`. It is off by default, applies to the
Pay-to-Go API, and is billed as normal Buckets storage. Copies stay until you
delete them.

Turn it on for a workspace in the console under **Settings → Asset storage**, or
with a signed-in session:

.. code-block:: bash

   curl -X PUT https://api.inferenceport.ai/v1/buckets/asset-storage \
     -H "Authorization: Bearer $SESSION_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"policy": {"enabled": true, "bucket_id": "<bucket_id>"}}'

.. list-table::
   :header-rows: 1
   :widths: 28 52 20

   * - Policy field
     - Meaning
     - Default
   * - ``enabled``, ``bucket_id``
     - Whether to save copies, and where
     - off
   * - ``modalities``
     - Any of ``image``, ``video``, ``audio``, ``3d``
     - all
   * - ``model_mode``, ``models``
     - ``all``, or ``include`` / ``exclude`` the listed models
     - ``all``
   * - ``prefix``
     - Key prefix in the bucket
     - ``generated/``
   * - ``organize``
     - Add type and date folders to the key
     - ``true``
   * - ``expires_in``
     - Lifetime in seconds of links to private copies (60 to 604800)
     - ``86400``
   * - ``allow_request_overrides``
     - Whether a request may send its own ``storage`` object
     - ``true``

A single API key can inherit, disable or replace the workspace setting with
``PUT /v1/buckets/asset-storage/keys/{key_id}``.

One request can set ``storage`` with any of ``enabled``, ``bucket_id``,
``prefix`` and ``expires_in``:

.. code-block:: json

   { "prompt": "A mountain lake", "storage": { "enabled": true, "bucket_id": "<bucket_id>" } }

If the override is invalid or not allowed, the request still runs but nothing is
saved.

The storage object
~~~~~~~~~~~~~~~~~~

When asset storage applies, JSON results carry a ``storage`` object beside the
output: on each item in ``data`` for images and 3D (``orbit_storage`` for a
preview video), and at the top level for video jobs and JSON speech replies.
When you ask for links on a synchronous video or audio request, it is on the
item in ``data``.

.. code-block:: json

   {
     "status": "stored",
     "bucket_id": "<bucket_id>",
     "bucket": "my-bucket",
     "key": "generated/image/2026/12/30/<id>.png",
     "url": "https://api.inferenceport.ai/public/buckets/<bucket_id>/object?...",
     "expires_at": 1798746400,
     "visibility": "private"
   }

``expires_at`` is ``null`` when the object is publicly readable. To get a new
link to a private copy, call ``POST /v1/buckets/{id}/asset-link`` with its
``key``.

Binary replies (MP4 or audio bytes) report the same result in the
``X-InferencePort-Asset-Storage``, ``X-InferencePort-Asset-URL`` and
``X-InferencePort-Asset-Bucket`` headers.

Saving the copy never fails the generation. If it can't be saved, ``storage``
is:

.. code-block:: json

   { "status": "failed", "code": "asset_storage_failed" }

A copy can be at most **64 MiB**. Larger files are still generated and returned;
ask for ``response_format: "url"`` to get a temporary link for them.
