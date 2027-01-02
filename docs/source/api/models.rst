.. meta::
   :description: List InferencePort models, read their prices and context sizes, use the lightning router, service tiers and workspace model aliases.

Models
======

One key reaches every model in the catalog. The catalog changes often, so read
it from the API or the
`model marketplace <https://inferenceport.ai/marketplace.html>`__ instead of
hard-coding a list.

List models
-----------

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/models

The response is OpenAI-compatible (``{"object": "list", "data": [...]}``).
Entries carry the ID, modalities and pricing. With a key, the list also
includes your active :doc:`deployments <../cloud/deployments>`.

Per-type listings are at ``/v1/text/models``, ``/v1/images/models``,
``/v1/videos/models``, ``/v1/audio/models``, ``/v1/3d/models``,
``/v1/embeddings/models``, ``/v1/decision/models`` and
``/v1/realtime/models``.

.. _model-data-policy:

Data handling and location
--------------------------

Entries in the ``/v1`` model lists say what happens to your prompts and outputs,
and where the model runs:

.. code-block:: json

   {
     "data_policy": {
       "training": false,
       "content_access": "abuse_monitoring_only",
       "zero_data_retention": false
     },
     "deployment_region": "global"
   }

.. list-table::
   :widths: 34 66
   :header-rows: 1

   * - Field
     - Meaning
   * - ``data_policy.training``
     - Whether prompts and outputs may be used to train models. ``null`` means
       we have not confirmed it.
   * - ``data_policy.content_access``
     - ``abuse_monitoring_only``: stored content is only used for abuse
       monitoring. ``provider``: the provider may also keep and use it for its
       own purposes. ``null``: not confirmed.
   * - ``data_policy.zero_data_retention``
     - ``true`` (Full ZDR): prompts and outputs are not stored after a live
       request. Batches and files you save are stored.
   * - ``datacenters``
     - Countries the model is known to run in, such as
       ``[{"country_code": "US"}]``.
   * - ``deployment_region``
     - ``global``, sent instead of ``datacenters`` when no country is confirmed.

One value covers all of a model's routes. An agent shows its backing model's
policy, and never Full ZDR.

Removed models
--------------

InferencePort removed ``muse-spark-1.3-contributor``
(``meta/muse-spark-1.3-contributor``) because its provider could use prompts and
outputs for training. A request that names it returns HTTP 410. Use
``muse-spark-1.3`` instead, which has its own price: check ``/v1/models``.

Kinds of model ID
-----------------

.. list-table::
   :widths: 34 66
   :header-rows: 1

   * - ID
     - Meaning
   * - ``lightning``
     - The automatic router: picks a model per request
   * - A catalog ID
     - That model, such as ``text-embedding-3-small``
   * - ``ipai-3-…``
     - :doc:`IPAI-3 adaptive models <../cloud/ipai-3>`
   * - ``agent/<username>/<agent-id>``
     - A :doc:`managed agent <../cloud/agents>`
   * - ``hf/<owner>/<model>``
     - A :doc:`model deployment <../cloud/deployments>`
   * - ``sparkbox/<id>``
     - Your :doc:`Sparkbox <../cloud/sparkboxes>`

Service tiers
-------------

Some models offer extra tiers with their own routing and price. Choose one with
a suffix on the model ID (``model:tier``) or with ``service_tier`` in the
request body. Don't send two that disagree.

Workspace model aliases
-----------------------

An alias lets your code use a stable name such as ``production`` while you
change the model behind it from the console.

.. code-block:: bash

   curl -X POST "https://api.inferenceport.ai/v1/model-aliases/item?name=production" \
     -H "Authorization: Bearer YOUR_SESSION_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"target_model": "lightning"}'

Then send ``"model": "production"``. Aliases belong to one personal or
organization workspace, can't shadow a public model ID, and bill at the target
model's rate. ``GET /v1/model-aliases`` lists them; ``PUT`` and ``DELETE`` on
the ``item`` path change and remove them.
