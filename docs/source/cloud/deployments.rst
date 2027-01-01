.. meta::
   :description: Turn on an open model with InferencePort model deployments and call it through the unified API for a monthly fee plus usage.

Model deployments
=================

A deployment switches on an open model from the deployment catalog for your
account or organization. You then call it through the normal chat API, without
running any infrastructure.

**Cost:** $0.50 per deployment each month, plus token usage. Deployments need
purchased credits; promotional credits don't count.

These routes need a session token or an API key with the
:doc:`management scope <../get-started/authentication>`. Calling a deployed
model needs only a normal key.

Find a model
------------

.. code-block:: bash

   curl "https://api.inferenceport.ai/v1/deploy/models?search=qwen&limit=20" \
     -H "Authorization: Bearer $IP_MANAGEMENT_KEY"

The response is paged (``page``, ``limit`` up to 200, ``total_pages``).
Deployable model IDs start with ``hf/``.

Deploy and call it
------------------

.. code-block:: bash

   curl -X POST https://api.inferenceport.ai/v1/deploy \
     -H "Authorization: Bearer $IP_MANAGEMENT_KEY" \
     -H "Content-Type: application/json" \
     -d '{"model_id": "hf/Author/ModelName"}'

Use the ``display_model_id`` from the deployment as ``model`` in
``POST /v1/chat/completions``. An ``hf/`` model with no active deployment returns
``404``.

Manage deployments
------------------

.. list-table::
   :widths: 52 48
   :header-rows: 1

   * - Request
     - Does
   * - ``GET /v1/deploy``
     - Lists your deployments
   * - ``GET /v1/deploy/{id}``
     - Shows one
   * - ``GET /v1/deploy/{id}/usage``
     - Shows its usage
   * - ``POST /v1/deploy/{id}/cancel``
     - Cancels at the end of the paid month
   * - ``POST /v1/deploy/{id}/uncancel``
     - Undoes a pending cancellation
   * - ``DELETE /v1/deploy/{id}``
     - Removes it

Organizations use the same actions under ``/v1/orgs/{slug}/deployments``.

.. note::

   Deployment models come from an upstream catalog. If one is removed there,
   your deployment is cancelled and the monthly fee is not refunded.

From a terminal, see :doc:`../cli/featherless`.
