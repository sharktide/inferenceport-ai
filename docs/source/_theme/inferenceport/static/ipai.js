/* InferencePort docs: theme switch, mobile navigation, copy buttons, search shortcut. */
(function () {
  "use strict";
  var root = document.documentElement;

  document.querySelectorAll("[data-ip-theme]").forEach(function (button) {
    button.addEventListener("click", function () {
      var next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try { localStorage.setItem("ip-docs-theme", next); } catch (e) { /* storage blocked */ }
    });
  });

  var menu = document.querySelector("[data-ip-menu]");
  function setMenu(open) {
    document.body.classList.toggle("ip-menu-open", open);
    if (menu) menu.setAttribute("aria-expanded", String(open));
  }
  if (menu) {
    menu.addEventListener("click", function () {
      setMenu(!document.body.classList.contains("ip-menu-open"));
    });
  }
  document.querySelectorAll("[data-ip-close]").forEach(function (el) {
    el.addEventListener("click", function () { setMenu(false); });
  });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") setMenu(false);
    var tag = (event.target && event.target.tagName) || "";
    if (event.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(tag) && !event.metaKey && !event.ctrlKey) {
      var input = document.querySelector(".ip-search input");
      if (input && input.offsetParent !== null) {
        event.preventDefault();
        input.focus();
      }
    }
  });

  function copy(text, button) {
    if (!navigator.clipboard) return;
    var label = button.textContent;
    navigator.clipboard.writeText(text).then(function () {
      button.textContent = "Copied";
      setTimeout(function () { button.textContent = label; }, 1600);
    });
  }

  document.querySelectorAll(".body div.highlight").forEach(function (block) {
    var pre = block.querySelector("pre");
    if (!pre) return;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "ip-copy";
    button.textContent = "Copy";
    button.addEventListener("click", function () {
      var clone = pre.cloneNode(true);
      /* Leave out line numbers and shell prompts. */
      clone.querySelectorAll(".linenos, .gp, .go").forEach(function (el) { el.remove(); });
      copy(clone.textContent.replace(/\n+$/, ""), button);
    });
    block.appendChild(button);
  });

  document.querySelectorAll("[data-ip-copy-page]").forEach(function (button) {
    button.addEventListener("click", function () {
      fetch(button.getAttribute("data-ip-copy-page"))
        .then(function (response) {
          if (!response.ok) throw new Error(String(response.status));
          return response.text();
        })
        .then(function (text) { copy(text, button); })
        .catch(function () { button.textContent = "Copy failed"; });
    });
  });

  /* Keep the current page visible in a long sidebar. */
  var current = document.querySelector(".ip-sidebar a.current");
  var sidebar = document.querySelector(".ip-sidebar");
  if (current && sidebar && current.offsetTop > sidebar.clientHeight - 80) {
    sidebar.scrollTop = current.offsetTop - sidebar.clientHeight / 2;
  }
})();
