.. meta::
   :description: InferencePort billing: prepaid Pay-to-Go credits, chat subscription quotas, organization seats, minimum balances and rate limits.

Billing and limits
==================

Three things are billed separately. Current prices are on the
`pricing page <https://inferenceport.ai/pricing.html>`__.

.. list-table::
   :widths: 26 46 28
   :header-rows: 1

   * - Charge
     - Covers
     - Paid with
   * - Pay-to-Go credits
     - Model API, deployments, Sparkboxes, Buckets and other usage-based
       services. One credit is one US dollar.
     - Prepaid wallet
   * - Chat subscription
     - Lightning chat and the :doc:`Generation API <../api/gen-api>`, with
       daily and weekly quotas.
     - Monthly plan
   * - Organization seats
     - Team features. Usage is billed on top.
     - Per seat, per month

Pay-to-Go credits
-----------------

* Buy credit packs in the `console <https://console.inferenceport.ai>`__.
* Each request is charged by what it used: tokens, images, seconds, requests
  or models, at the model's rate. The catalog at ``GET /v1/models`` and the
  `model marketplace <https://inferenceport.ai/marketplace.html>`__ list rates.
* :doc:`IPAI-3 <../cloud/ipai-3>` and LTRA2 Research (``ltra-2-research``)
  bill their listed token rates on internal work and tool rounds too, with no
  per-request cap. See :ref:`IPAI-3 billing <ipai-3-billing>`.
* Text requests are refused with HTTP ``402`` when the balance is under the
  minimum, currently $0.50.
* Charges smaller than 0.0001 credits accumulate per personal wallet and are
  rounded up once, after seven days, if a positive remainder is left.
* Some features, such as :doc:`model deployments <../cloud/deployments>`,
  need purchased credits and don't accept promotional credits.

Check your balance and history. The ledger needs a session token or a key with
the :doc:`management scope <authentication>`:

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/me \
     -H "Authorization: Bearer $IP_API_KEY"

   curl "https://api.inferenceport.ai/v1/credits/ledger?limit=50" \
     -H "Authorization: Bearer $IP_MANAGEMENT_KEY"

Rate limits
-----------

The Pay-to-Go API allows 120 requests per minute per identity by default.
Some services have their own limits, listed on their pages. A ``429`` response
carries a ``Retry-After`` header; wait that many seconds before retrying.

Chat subscriptions
------------------

Free, AI Light, AI Core, AI Creator and AI Professional set how much cloud
chat, image, video, audio and AI Shield use is included. See
`pricing <https://inferenceport.ai/pricing.html>`__ for each plan's quotas.
``GET /usage`` returns what you have used.
