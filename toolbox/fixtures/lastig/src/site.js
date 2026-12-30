(function () {
  'use strict';
  var one = function (selector, root) { return (root || document).querySelector(selector); };
  var all = function (selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); };
  var on = function (element, type, handler) { if (element) element.addEventListener(type, handler); };

  // The notice about cookies: once it is closed it stays away.
  var notice = one('#melding');
  if (notice) {
    if (document.cookie.indexOf('gezien=1') >= 0) notice.hidden = true;
    on(one('button', notice), 'click', function () {
      document.cookie = 'gezien=1; path=/; SameSite=Lax';
      notice.hidden = true;
      /*@bad 2.4.3-melding*/one('.voet a').focus();/*@good*//*@end*/
    });
  }

  // The menu: a button that shows a list of links.
  var menuButton = one('.menuknop');
  var menu = one('#menu');
  function showMenu(open) {
    menu.hidden = !open;
    /*@bad 4.1.2-uitklapmenu*//*@good*/menuButton.setAttribute('aria-expanded', String(open));/*@end*/
  }
  on(menuButton, 'click', function () { showMenu(menu.hidden); });
  on(menu && menu.parentNode, 'keydown', function (event) {
    if (event.key === 'Escape' && !menu.hidden) { showMenu(false); menuButton.focus(); }
  });
  // Whoever goes on with Tab leaves the menu behind; open it would lie over the links after it.
  on(menu && menu.parentNode, 'focusout', function (event) {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) showMenu(false);
  });

  // Highlights that change by themselves, with a button to hold them.
  var highlight = one('#wissel');
  if (highlight) {
    var lines = all('li', one('#wissel-regels'));
    var at = 0;
    var running = true;
    setInterval(function () {
      if (!running) return;
      at = (at + 1) % lines.length;
      one('#wissel-tekst').textContent = lines[at].textContent;
    }, 4000);
    on(one('#wissel-knop'), 'click', function (event) {
      running = !running;
      event.currentTarget.textContent = running ? 'Wisselen stoppen' : 'Wisselen starten';
    });
  }
  /*@bad 2.1.4-wisselend*/if (highlight) document.addEventListener('keydown', function (event) {
    if (event.key === 'm') showMenu(menu.hidden);
  });/*@good*//*@end*/

  // The routes: a panel with choices, and the list that follows them.
  var panel = one('#filterpaneel');
  var panelButton = one('#filterknop');
  var haze = one('#waas');
  function showPanel(open) {
    panel.hidden = !open;
    /*@bad 2.4.3-filterpaneel*/panel.style.position = 'absolute'; panel.style.top = panelButton.offsetTop + panelButton.offsetHeight + 'px';/*@good*//*@end*/
    haze.hidden = !open;
    panelButton.setAttribute('aria-expanded', String(open));
  }
  /*@bad 2.1.1-waas*/on(panelButton, 'click', function () { showPanel(true); });
  on(haze, 'click', function () { showPanel(false); });/*@good*/on(panelButton, 'click', function () { showPanel(panel.hidden); });
  on(haze, 'click', function () { showPanel(false); });
  on(one('#filter-sluiten'), 'click', function () { showPanel(false); panelButton.focus(); });
  on(panel, 'keydown', function (event) { if (event.key === 'Escape') { showPanel(false); panelButton.focus(); } });
  // Whoever walks on past the panel leaves no dark layer over the page behind.
  on(panel, 'focusout', function (event) {
    if (event.relatedTarget && event.relatedTarget !== panelButton && !panel.contains(event.relatedTarget)) showPanel(false);
  });/*@end*/
  all('#filterpaneel input').forEach(function (box) {
    box.addEventListener('change', function () {
      var chosen = all('#filterpaneel input:checked').map(function (input) { return input.value; });
      all('#routes > li').forEach(function (item) { item.hidden = chosen.length > 0 && chosen.indexOf(item.getAttribute('data-soort')) < 0; });
      /*@bad 4.1.3-filter*/one('#routes-aantal').textContent = all('#routes > li').filter(function (item) { return !item.hidden; }).length + ' routes gevonden';/*@good*//*@end*/
    });
  });

  // The layers of the map.
  var layers = one('#lagen');
  if (layers) {
    var boxes = all('input', layers);
    layers.addEventListener('keydown', function (event) {
      /*@bad 2.1.2-lagenkiezer*/if (event.key === 'Tab') {
        event.preventDefault();
        boxes[(boxes.indexOf(event.target) + (event.shiftKey ? boxes.length - 1 : 1)) % boxes.length].focus();
      }/*@good*/if (event.key === 'Tab' && !event.shiftKey && event.target === boxes[boxes.length - 1]) {
        event.preventDefault();
        boxes[0].focus();
      }
      if (event.key === 'Escape') one('#na-kaart').focus();/*@end*/
    });
    boxes.forEach(function (box) {
      box.addEventListener('change', function () { all('.' + box.value).forEach(function (part) { part.style.display = box.checked ? '' : 'none'; }); });
    });
  }

  // The list to choose a location from.
  var choice = one('.keuze');
  if (choice) {
    var field = one('input', choice);
    var list = one('ul', choice);
    var options = all('li', list);
    var active = -1;
    var mark = function (index) {
      active = index;
      options.forEach(function (option, position) { option.setAttribute('aria-selected', String(position === index)); });
      if (index >= 0) field.setAttribute('aria-activedescendant', options[index].id);
      else field.removeAttribute('aria-activedescendant');
    };
    var showList = function (open) {
      list.hidden = !open;
      field.setAttribute('aria-expanded', String(open));
      if (!open) mark(-1);
    };
    var take = function (index) {
      one('.waarde', choice).textContent = options[index].textContent;
      field.value = options[index].textContent;
      showList(false);
    };
    field.addEventListener('focus', function () { one('.keuze-vak', choice).classList.add('met-focus'); });
    field.addEventListener('blur', function () { one('.keuze-vak', choice).classList.remove('met-focus'); showList(false); });
    one('.keuze-vak', choice).addEventListener('mousedown', function (event) { event.preventDefault(); field.focus(); });
    one('.keuze-vak', choice).addEventListener('click', function () { showList(list.hidden); });
    list.addEventListener('mousedown', function (event) { event.preventDefault(); });
    options.forEach(function (option, index) { option.addEventListener('click', function () { take(index); }); });
    field.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (list.hidden) showList(true);
        mark((active + (event.key === 'ArrowDown' ? 1 : options.length - 1) + (active < 0 && event.key === 'ArrowUp' ? 1 : 0)) % options.length);
      } else if (event.key === 'Enter' && !list.hidden) {
        event.preventDefault();
        if (active >= 0) take(active);
      } else if (event.key === 'Escape') showList(false);
      else if (event.key !== 'Tab') event.preventDefault();
    });
  }

  on(one('.uitlegknop'), 'click', function (event) {
    var text = one('#groepsuitleg');
    text.hidden = !text.hidden;
    event.currentTarget.setAttribute('aria-expanded', String(!text.hidden));
  });

  // The reservation: an address is looked at when the visitor leaves the field, the rest on sending.
  var form = one('#reservering');
  if (form) {
    var mail = one('#email');
    var name = one('#naam');
    var message = function (input, text) {
      var line = one('#' + input.id + '-melding');
      line.textContent = text;
      line.hidden = !text;
      /*@bad 3.3.1-foutregel*/input.style.border = text ? '2px solid #a11212' : '';
      line.hidden = true;/*@good*/if (text) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', line.id); }
      else { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); }/*@end*/
      return text;
    };
    var checkMail = function () { return message(mail, /^\S+@\S+\.\S+$/.test(mail.value) ? '' : 'Vul een e-mailadres in, zoals naam@voorbeeld.nl.'); };
    var checkName = function () { return message(name, name.value.trim() ? '' : 'Vul uw naam in.'); };
    mail.addEventListener('blur', checkMail);
    one('#voorbeeld').addEventListener(/*@bad 2.5.2-voorbeeld*/'mousedown'/*@good*/'click'/*@end*/, function (event) {
      var example = one('#voorbeeldtekst');
      example.hidden = !example.hidden;
      event.currentTarget.setAttribute('aria-expanded', String(!example.hidden));
    });
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var left = [[name, checkName()], [mail, checkMail()]].filter(function (pair) { return pair[1]; });
      var overview = one('#overzicht');
      var chosen = one('#gekozen');
      // What stood there belongs to the answers of before.
      chosen.hidden = true;
      one('#klaar').textContent = '';
      /*@bad 3.3.1-foutregel*/if (left.length) return;/*@good*/overview.hidden = left.length === 0;
      one('ul', overview).innerHTML = left.map(function (pair) { return '<li><a href="#' + pair[0].id + '">' + pair[1] + '</a></li>'; }).join('');
      if (left.length) return overview.focus();/*@end*/
      var extras = all('.vinkjes input:checked').map(function (box) { return box.parentNode.textContent.trim(); });
      var answers = [
        ['Naam', name.value.trim()],
        ['E-mailadres', mail.value.trim()],
        ['Plek', one('#plek').value],
        ['Aantal personen', one('#personen').value],
        ['Extra wensen', extras.join(', ')]
      ];
      var list = one('dl', chosen);
      list.textContent = '';
      answers.forEach(function (answer) {
        list.appendChild(document.createElement('dt')).textContent = answer[0];
        list.appendChild(document.createElement('dd')).textContent = answer[1] || 'Niet ingevuld';
      });
      chosen.hidden = false;
      one('#klaar').textContent = 'Uw overzicht is klaar. Er is nog niets verstuurd.';
    });
  }

  // The tabs with the seasons.
  var tabs = all('.tabbladen [role="tab"]');
  var showTab = function (index, focus) {
    tabs.forEach(function (tab, position) {
      tab.setAttribute('aria-selected', String(position === index));
      tab.tabIndex = position === index ? 0 : -1;
      one('#' + tab.getAttribute('aria-controls')).hidden = position !== index;
    });
    if (focus) tabs[index].focus();
  };
  tabs.forEach(function (tab, index) {
    tab.addEventListener('click', function () { showTab(index, false); });
    /*@bad 2.1.1-tabbladen*//*@good*/tab.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowRight') showTab((index + 1) % tabs.length, true);
      if (event.key === 'ArrowLeft') showTab((index + tabs.length - 1) % tabs.length, true);
      if (event.key === 'Home') { event.preventDefault(); showTab(0, true); }
      if (event.key === 'End') { event.preventDefault(); showTab(tabs.length - 1, true); }
    });/*@end*/
  });

  // The explanation of a word.
  var term = one('.term');
  /*@bad 1.4.13-toelichting*//*@good*/if (term) {
    var note = one('.toelichting', term);
    var show = function (open) { return function () { note.hidden = !open; }; };
    term.addEventListener('mouseenter', show(true));
    term.addEventListener('mouseleave', show(false));
    one('button', term).addEventListener('focus', show(true));
    one('button', term).addEventListener('blur', show(false));
    document.addEventListener('keydown', function (event) { if (event.key === 'Escape') note.hidden = true; });
  }/*@end*/
  on(one('#feestdagen-knop'), 'click', function (event) {
    var days = one('#feestdagen');
    days.hidden = !days.hidden;
    if (event.currentTarget.hasAttribute('aria-expanded')) event.currentTarget.setAttribute('aria-expanded', String(!days.hidden));
  });

  /*@bad 3.2.2-volgorde*/on(one('#volgorde'), 'change', function (event) { location.href = '/zoeken.html?volgorde=' + event.target.value; });/*@good*//*@end*/
})();
