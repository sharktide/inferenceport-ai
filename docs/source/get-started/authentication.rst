.. meta::
   :description: Authenticate to the InferencePort API with API keys or session tokens, restrict keys by budget, model and scope, and bill an organization.

Authentication and API keys
===========================

Send a bearer token on every request:

.. code-block:: text

   Authorization: Bearer YOUR_TOKEN

Two kinds of token work:

API key
   A long-lived key that starts with ``ipa_live_``. Use it from servers,
   scripts and CI. It is stored hashed and can be revoked at any time.

Session token
   The access token of a signed-in user. The console and apps use it, and most
   management actions (creating keys, editing organizations) require it.

Anthropic SDKs can send the key in ``x-api-key`` on ``/v1/messages``. See
:doc:`../api/text-protocols`.

.. warning::

   Never ship an API key in browser or mobile code. Anyone who reads it can
   spend your credits.

Create a key
------------

Create keys in the `console <https://console.inferenceport.ai>`__, or with
``POST /v1/lightning-api-keys`` using a session token. An API key can't create
or change API keys.

.. code-block:: bash

   curl -X POST https://api.inferenceport.ai/v1/lightning-api-keys \
     -H "Authorization: Bearer YOUR_SESSION_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "name": "production-backend",
       "expiresAt": "2027-12-31T00:00:00Z",
       "monthly_credit_limit": 25,
       "allowed_modalities": ["text", "embedding"]
     }'

The response holds ``rawKey`` once. Store it then; it can't be shown again.

Restrict a key
--------------

.. list-table::
   :widths: 30 70
   :header-rows: 1

   * - Field
     - Effect
   * - ``name``
     - Required, up to 64 characters.
   * - ``expiresAt``
     - ISO 8601 time after which the key stops working.
   * - ``monthly_credit_limit``
     - Most credits the key can spend in a calendar month (UTC).
   * - ``allowed_models``
     - Model IDs the key may call.
   * - ``allowed_modalities``
     - Any of ``text``, ``image``, ``video``, ``audio``, ``3d``,
       ``embedding``, ``realtime``, ``decision``.
   * - ``scopes``
     - Which products the key may use: ``generation``, ``shield``,
       ``buckets``, ``sparkboxes``, ``mcp`` and ``management``. New keys get
       all of these except ``management``.

``PATCH /v1/lightning-api-keys/{key_id}`` (session token) changes the limit,
model list, modalities or scopes. ``DELETE`` on the same path revokes the key
immediately.

The management scope
^^^^^^^^^^^^^^^^^^^^

Model calls, batches, Shield, Buckets, Sparkbox calls and Council MCP work with
a default key. Routes that manage your account, such as agents, deployments,
the credit ledger and model aliases, also need the ``management`` scope or a
session token; a default key gets ``403`` there. Grant ``management`` only to
keys that need it.

Organization keys
-----------------

An organization key bills the organization's wallet and follows its policy.
Create one in the console under the organization, or with ``ipx org keys``.
On Team and higher plans a key can also carry an IP allowlist.

A signed-in user can bill an organization by adding its slug:

.. code-block:: text

   X-InferencePort-Org: acme

See :doc:`../cloud/organizations`.

Buckets credentials
-------------------

:doc:`Buckets <../api/buckets>` uses its own S3 access keys (SigV4), separate
from API keys.
