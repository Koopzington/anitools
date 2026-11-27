import { arrow, computePosition, flip, offset, shift } from '@floating-ui/dom'
import DataTable from 'datatables.net-dt'

const handleResponse = async (response: Response): Promise<any> => {
  const json = await response.json()

  return response.ok ? json : await Promise.reject(json)
}

// Function for eventlistener delegation. For cases where you want to listen to an event on elemens that might not exist yet
const on = function (wrapperSelector: string, eventName: string, targetSelector: string, fn: Function): EventListener {
  const element = document.querySelector(wrapperSelector)

  const handler: EventListener = function (event: Event) {
    const possibleTargets = element.querySelectorAll(targetSelector)
    const target = event.target
    let el: EventTarget | null
    let p: Element

    for (let i = 0, l = possibleTargets.length; i < l; i++) {
      el = target
      p = possibleTargets[i]

      while (el !== null && el !== element) {
        if (el === p) {
          return fn.call(p, event)
        }

        el = el.parentNode
      }
    }
  }

  element.addEventListener(eventName, handler)

  return handler
}

const htmlToNode = (html) => {
  const template = document.createElement('template')
  template.innerHTML = html.trim().replace(/\>[\r\n\t ]+\</g, "><")
  const nNodes = template.content.childNodes.length
  if (nNodes !== 1) {
    throw new Error(
        `html parameter must represent a single node; got ${nNodes}. ` +
        'Note that leading or trailing spaces around an element in your ' +
        'HTML, like " <img/> ", get parsed as text nodes neighbouring ' +
        'the element; call .trim() on your input to avoid this.'
    );
  }

  return template.content.firstChild;
}

DataTable.ext.classes.paging.button = 'page-link'
DataTable.ext.classes.paging.active = 'active'
/* We still require the dataTable class for the vendor CSS rules */
DataTable.ext.classes.table = 'dataTable dt-table'

const generateHash = async (message): Promise<string> => {
  const data = new TextEncoder().encode(message);
  const hash = await window.crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hash))
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("")
}

const tooltip = (element: HTMLElement) => {
  if (! Object.hasOwn(element.dataset, 'tooltip')) {
    throw new Error('Method called on an element without "data-tooltip" attribute')
  }

  const t: HTMLDivElement = document.createElement('div')
  t.classList.add('tooltip')
  t.innerText = element.dataset.tooltip!

  const arr = document.createElement('div')
  arr.classList.add('tooltip-arrow')
  t.insertAdjacentElement('beforeend', arr)
  element.insertAdjacentElement('afterend', t)

  function update() {
    computePosition(element, t, {
      placement: element.dataset.placement ?? 'top',
      middleware: [
        offset(6),
        flip(),
        shift({padding: 5}),
        arrow({element: arr}),
      ],
    }).then(({x, y, placement, middlewareData}) => {
      Object.assign(t.style, {
        left: `${x}px`,
        top: `${y}px`,
      })

      // Accessing the data
      const {x: arrowX, y: arrowY} = middlewareData.arrow;
    
      const staticSide = {
        top: 'bottom',
        right: 'left',
        bottom: 'top',
        left: 'right',
      }[placement.split('-')[0]];
    
      Object.assign(arr.style, {
        left: arrowX != null ? `${arrowX}px` : '',
        top: arrowY != null ? `${arrowY}px` : '',
        right: '',
        bottom: '',
        [staticSide]: '-4px',
      });
    })
  }

  function showTooltip() {
    t.style.display = 'block';
    update();
  }
  
  function hideTooltip() {
    t.style.display = '';
  }
  
  // Apply eventlisteners
  [
    ['mouseenter', showTooltip],
    ['mouseleave', hideTooltip],
    ['focus', showTooltip],
    ['blur', hideTooltip],
  ].forEach(([event, listener]) => {
    element.addEventListener(event, listener);
  });

  element.classList.add('tooltip-loaded')
}

const escapeSpecialChars = (input: string): string => {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export {
  on,
  handleResponse,
  htmlToNode,
  generateHash,
  tooltip,
  escapeSpecialChars
}
