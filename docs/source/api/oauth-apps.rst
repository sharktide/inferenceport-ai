OAuth applications
==================

Let someone use their own InferencePort credits in your application. They
choose a monthly spending limit and approve specific API operations. Your app
receives an InferencePort bearer token and never needs the user's personal key.

Register a client
-----------------

Open `Connected apps <https://console.inferenceport.ai/authorized-apps/>`_
in your personal workspace and select **Register app**. Enter a recognizable
name, one to ten callback URLs and only the permissions you need. Use exact
HTTPS URLs with a path and no wildcard, query or fragment. For local development
you can use HTTP on localhost or 127.0.0.1.

Choose a **public** client for a browser or native app. A **confidential**
client requires a server to protect the secret shown once on registration.
Both use the authorization code flow with S256 PKCE.

InferencePort registers a public upstream client through Supabase Dynamic
Client Registration (DCR). The client ID is shared. Supabase redirects to
Lightning, which verifies the same user approved both steps. The callbacks
you enter are the final destinations for your application. Use the endpoints
below for delegated spending. Existing Supabase-only registrations and
sign-in grants do not convey a spending permission.

Permissions
-----------

Request a space-separated subset of the registered permissions. Each permits
only POST requests to the listed endpoint.

.. list-table::
   :header-rows: 1

   * - Scope
     - Endpoint
   * - ``chat``
     - ``/v1/chat/completions``
   * - ``embeddings``
     - ``/v1/embeddings``
   * - ``images``
     - ``/v1/images/generations``
   * - ``speech``
     - ``/v1/audio/speech``
   * - ``transcription``
     - ``/v1/audio/transcriptions``

These tokens cannot manage the account, read the wallet, list files, invoke
managed agents or access an organization. The user pays the usual model rates.

Start authorization
-------------------

This Python example assumes a server-side session unique to the browser.
Generate new state and a new verifier for every attempt. Keep both in the
session and redirect the browser to the resulting URL.

.. code-block:: python

   import base64
   import hashlib
   import secrets
   from urllib.parse import urlencode
   import requests

   client_id = "YOUR_CLIENT_ID"
   callback = "https://app.example.com/oauth/callback"
   api = "https://api.inferenceport.ai/v1"
   verifier = secrets.token_urlsafe(48)
   state = secrets.token_urlsafe(32)
   session["oauth"] = (state, verifier)
   challenge = base64.urlsafe_b64encode(
       hashlib.sha256(verifier.encode()).digest()
   ).decode().rstrip("=")
   url = "https://console.inferenceport.ai/authorized-apps/?" + urlencode({
       "client_id": client_id, "redirect_uri": callback,
       "response_type": "code", "scope": "chat embeddings",
       "state": state, "code_challenge": challenge,
       "code_challenge_method": "S256",
   })

Handle the callback
-------------------

Use the same account in the console and on the Supabase authorization screen.
The callback receives ``state`` and either ``code`` or ``error=access_denied``.
Validate state even on denial. Exchange each code once within three minutes.
Use form encoding. For confidential clients, include ``client_secret`` in
both token requests and keep it on the server.

.. code-block:: python

   # query is the callback's query parameter mapping.
   expected, verifier = session.pop("oauth")
   if not secrets.compare_digest(query.get("state", ""), expected):
       raise ValueError("Unexpected OAuth state")
   if "error" in query or not query.get("code"):
       raise PermissionError("Authorization did not complete")

   client = {"client_id": client_id}
   # Confidential clients also set client["client_secret"] from a secret store.
   response = requests.post(api + "/oauth/token", data={
       **client, "grant_type": "authorization_code", "code": query["code"],
       "redirect_uri": callback, "code_verifier": verifier,
   }, timeout=15)
   response.raise_for_status()
   tokens = response.json()
   headers = {"Authorization": "Bearer " + tokens["access_token"]}
   result = requests.post(api + "/chat/completions", headers=headers, json={
       "model": "YOUR_CHAT_MODEL",
       "messages": [{"role": "user", "content": "Hello"}],
   }, timeout=90)
   result.raise_for_status()

Refresh and revoke
------------------

The token response includes ``token_type``, ``scope``, ``access_token``,
``refresh_token`` and ``expires_in`` in seconds. Access lasts up to one hour.
Serialize refreshes per grant and atomically replace both credentials. Refresh
invalidates the previous pair. Reusing a spent refresh token revokes the grant.

.. code-block:: python

   renewed = requests.post(api + "/oauth/token", data={
       **client, "grant_type": "refresh_token",
       "refresh_token": tokens["refresh_token"],
   }, timeout=15)
   renewed.raise_for_status()
   tokens = renewed.json()

On disconnect, POST the current access or refresh token as the form field
``token`` to ``/v1/oauth/revoke``. Discard both credentials. Users can revoke
spending or the underlying Supabase sign-in permission in **Connected apps**.
Editing an app rotates its secret and disconnects everyone. Deleting it also
removes the Supabase registration.

Billing and recovery
--------------------

A grant lasts 30 days and uses one personal API key slot. The user sets a
limit of 0.0001 to 10,000 credits per UTC calendar month. A grant that spans
a month boundary can spend up to the limit in each month. Refresh preserves
usage. Reauthorization replaces the previous grant and starts a fresh budget.
Normal wallet rules, including enabled auto top-up, still apply.

On a 401, check expiry and refresh once if appropriate. For ``invalid_grant``,
start authorization again. A 403 indicates an unavailable operation or missing
permission. A 402 can mean insufficient funds or an exhausted budget.
A 409 during exchange can indicate the personal key quota has been reached.
