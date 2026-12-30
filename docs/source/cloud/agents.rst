.. meta::
   :description: Create managed agents with a base model, system prompt and MCP servers, and call them through the chat completions API as agent/username/agent-id.

Managed agents
==============

A managed agent is a base model plus your instructions and, optionally, MCP
tool servers. InferencePort runs it, and you call it like any model, using the
ID ``agent/<username>/<agent-id>``.

Create an agent
---------------

You need an agent username first: set it in the console, or with
``PUT /v1/agents/profile``. Managing agents needs a session token or an API key
with the :doc:`management scope <../get-started/authentication>`; calling one
needs only a normal key.

.. code-block:: bash

   curl -X POST https://api.inferenceport.ai/v1/agents \
     -H "Authorization: Bearer $IP_MANAGEMENT_KEY" \
     -H "Content-Type: application/json" \
     -d '{
       "agent_id": "support",
       "name": "Support assistant",
       "model": "lightning",
       "system_prompt": "Answer from our support policy. Be brief.",
       "visibility": "private",
       "payer": "caller",
       "mcp_servers": [
         {
           "name": "tickets",
           "url": "https://mcp.example.com/mcp",
           "transport": "http",
           "auth_type": "bearer",
           "auth_token": "YOUR_MCP_TOKEN"
         }
       ]
     }'

.. list-table::
   :widths: 24 76
   :header-rows: 1

   * - Field
     - Meaning
   * - ``agent_id``
     - 3 to 40 lowercase letters, digits, ``-`` or ``_``
   * - ``model``
     - Base model ID. It must support tools if you add MCP servers.
   * - ``system_prompt``
     - Instructions, up to 32,000 characters
   * - ``visibility``
     - ``private`` (default) or ``public``
   * - ``registry``
     - ``published`` or ``unlisted``: whether a public agent is listed
   * - ``payer``
     - ``caller`` (default) or ``owner``: whose credits each call spends
   * - ``mcp_servers``
     - Up to 10 servers. ``transport`` is ``auto``, ``http`` or ``sse``;
       ``auth_type`` is ``none``, ``bearer`` or ``api_key``. Stored tokens are
       redacted in responses.

Call it
-------

.. code-block:: bash

   curl https://api.inferenceport.ai/v1/chat/completions \
     -H "Authorization: Bearer $IP_API_KEY" \
     -H "Content-Type: application/json" \
     -d '{
       "model": "agent/acme/support",
       "messages": [{"role": "user", "content": "Where is my order?"}]
     }'

Send ``"tool_choice": "none"`` to stop the agent from using its MCP tools for
a request.

.. warning::

   With ``"payer": "owner"``, every call spends **your** credits. Use it for a
   public agent only if you accept that cost.

Share and manage
----------------

* ``PATCH`` and ``DELETE /v1/agents/{username}/{agent_id}`` update or remove
  an agent.
* Invite people with ``POST /v1/agents/invite/{username}/{agent_id}`` and manage
  them under ``/v1/agents/{username}/{agent_id}/members``.
* ``GET /v1/agents/registry`` lists published agents.

From a terminal, see :doc:`../cli/agents`.
