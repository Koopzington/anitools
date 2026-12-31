/* global localStorage */

import { htmlToNode, on, tooltip } from '../commonLib'
import Columns from '../Columns'
import Tool from '../Interfaces/Tool'
import Filters from '../Filters'
import { Api, ConfigColumnDefsSingle } from 'datatables.net'
import ActivityLister from '../ActivityLister'
import Settings from '../Settings'
import AniList from 'AniList'
import DataTable from 'datatables.net-dt'
import AniTools from 'AniTools'
import { mediaTypeSelect, userNameField, loadButton } from '../GlobalElements'
import { computePosition, flip, shift } from '@floating-ui/dom'
import { ColumnSort, Media } from 'types'

const enablePageJump = (table: Api<HTMLTableElement>): void => {
  const jump = (): void => {
    const { page, pages } = table.page.info()
    const input = window.prompt(`Jump to page (1–${pages})`, String(page + 1))?.trim()
    if (input === undefined) return

    const target = Number(input)
    if (!/^\d+$/.test(input) || target < 1 || target > pages) {
      window.alert(`Enter a whole page number from 1 to ${pages}.`)
      return
    }
    if (target !== page + 1) table.page(target - 1).draw('page')
  }

  // DataTables rebuilds the pager on both data changes and column resizing.
  const addButtons = (): void => {
    table.table().container().querySelectorAll('.dt-paging span.ellipsis').forEach(gap => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'page-link ellipsis'
      button.textContent = gap.textContent
      button.title = 'Jump to page'
      button.setAttribute('aria-label', button.title)
      button.setAttribute('aria-controls', table.table().node().id)
      button.addEventListener('click', jump)
      gap.replaceWith(button)
    })
  }
  table.on('draw.dt.pageJump column-sizing.dt.pageJump', addButtons)
  table.one('destroy.dt', () => table.off('.pageJump'))
  addButtons()
}

class BetterList implements Tool {
  private readonly Settings: Settings
  private readonly Filters: Filters
  private readonly Columns: Columns
  private readonly ActivityLister: ActivityLister
  private readonly AniList: AniList
  private readonly AniTools: AniTools
  private table: Api<HTMLTableElement> | undefined
  private tableElement: HTMLTableElement | undefined
  private currentPageData: Media[] = []
  private copyLinkHandler: EventListener | undefined
  private copyCodeHandler: EventListener | undefined
  private activityButtonHandler: EventListener | undefined
  private spoilerHandler: EventListener | undefined
  private debouncer: number
  private curUserInfo: ALUserInfo | undefined
  private abortController: AbortController
  private readonly mediaTemplate = `
    <div class="media">
      <a class="media-link" target="_blank">
        <img class="media-cover">
        <span class="media-list-status"></span>
      </a>
      <a class="media-title" target="_blank"></a>
    </div>
  `
  private mediaTemplateElement: HTMLTemplateElement
  private coverScrollObserver: IntersectionObserver
  private coverCurPage: number
  private readonly coverBatchSize = 40
  private coverSortColumnElement: HTMLSelectElement
  private coverSortDirectionElement: HTMLSelectElement

  constructor (aniTools: AniTools, settings: Settings, filters: Filters, columns: Columns, aniList: AniList) {
    this.AniTools = aniTools
    this.Settings = settings
    this.Filters = filters
    this.Columns = columns
    this.AniList = aniList
    this.ActivityLister = new ActivityLister()
    this.mediaTemplateElement = document.createElement('template')
    this.mediaTemplateElement.innerHTML = this.mediaTemplate
  }

  private readonly colVisibilityHandler: EventListener = (ev): void => {
    if (this.table === undefined) {
      return
    }
    const col = this.table.column(ev.target!.dataset.column.toString() + ':name')
    col.visible(!col.visible())
    // We need to reload the page because previously invisible data might not be present now
    if (this.Settings.betterListMode() === 'table') {
      this.updateTable()
    } else if (this.Settings.betterListMode() === 'cover') {
      this.updateCovers()
    }
  }

  private readonly spoilerEventListener: EventListener = (ev): void => {
    ev.target!.classList.remove('spoiler')
  }

  private readonly request = async (): Promise<void> => {
    loadButton.innerHTML = '<i class="fas fa-spinner fa-spin"></i>'

    localStorage.setItem('userName', userNameField.value)
    if (userNameField.value.length > 0) {
      this.curUserInfo = await this.AniList.getUserInfo(userNameField.value)
    } else {
      this.curUserInfo = undefined
    }
    await this.Filters.updateFilters(mediaTypeSelect.value)
    loadButton.innerHTML = 'Reload'
    
    if (this.Settings.betterListMode() === 'table') {
      this.updateTable()
    } else if (this.Settings.betterListMode() === 'cover') {
      this.updateCovers()
    }
  }

  public readonly load = async () => {
    if (this.Settings.betterListMode() === 'table') {
      this.loadTable()
    } else if (this.Settings.betterListMode() === 'cover') {
      this.loadCovers()
    }

    this.Settings.addEventListener('betterlist-mode-switched', async () => {
      if (this.table !== undefined) {
        this.table.destroy()
        this.table = undefined
      }

      if (this.Settings.betterListMode() === 'table') {
        document.querySelector('#media-container')!.remove()
        if (this.mediaSortContainer !== undefined) {
          this.mediaSortContainer.remove()
        }
        await this.loadTable()
      } else if (this.Settings.betterListMode() === 'cover') {
        this.tableElement!.innerHTML = ''
        await this.loadCovers()
      }

      await this.request()
    });

    // Toggle visibility of columns via click
    document.querySelectorAll('.toggle-column').forEach((b) => {
      b.addEventListener('click', this.colVisibilityHandler)
    })

    mediaTypeSelect.value = localStorage.getItem('mediaType') ?? 'ANIME'
    mediaTypeSelect.addEventListener('change', this.mediaTypeChangeHandler)

    // Column filters
    this.Filters.addEventListener('filter-changed', this.filterChangeHandler)

    loadButton.addEventListener('click', this.request)

    await this.request()

    let response: Response
    response = await this.AniTools.fetch('/scrapeState')

    const json = await response?.json()
    
    document.querySelector('.sidebar-content')?.prepend(
      htmlToNode(`<span style="justify-content: center;text-align: center;" class="d-flex mb-5">
        Last data refresh:<br>` + json.anime + `</span>`)
    )

    console.log('Module BetterList loaded.')
  }

  private readonly loadTable = async () => {
    // Create <table>
    const t: HTMLTableElement = document.createElement('table')
    t.classList.add('table-inner-bordered', 'table-striped', 'betterlist-table')
    t.style.width = '100%'
    this.tableElement = t
    document.querySelector('#page-content')!.insertAdjacentElement('beforeend', t)

    // Setup Copy-Links
    this.copyLinkHandler = on('.betterlist-table', 'click', '.copy-me', this.copyLinkEventListener)
    this.copyCodeHandler = on('.betterlist-table', 'click', '.copy-code', this.copyCodeEventListener)
    this.activityButtonHandler = on('.betterlist-table', 'click', '.show-activity', this.activityButtonEventListener)
    this.spoilerHandler = on('.betterlist-table', 'click', '.spoiler', this.spoilerEventListener)
    on('.betterlist-table', 'mouseenter', '[data-tooltip]:not(.tooltip-loaded)', (ev) => {
      tooltip(ev.target)
    })
  }

  private readonly loadCovers = async () => {
    // Create grid
    const g: HTMLDivElement = document.createElement('div')
    g.id = 'media-container'
    document.querySelector('#page-content')!.insertAdjacentElement('beforeend', g)
    this.coverScrollObserver = new IntersectionObserver(
      (entries, observer) => {
        // Once the element was seen we no longer need to observe it
        entries.forEach((entry) => {
          console.log(entry, entry.target)
          if (entry.intersectionRatio < 0.5) {
            return
          }

          ++this.coverCurPage
          this.getPageforCovers()
          observer.unobserve(entry.target)
        })
      },
      {
        root: document.querySelector('.content-wrapper'),
        threshold: 0.5
      }
    )

    this.coverSortColumnElement = document.createElement('select')
    this.coverSortColumnElement.classList.add('form-control')
    this.updateSortColumnElement()

    let directionSelect = document.createElement('select')
    directionSelect.classList.add('form-control')
    let asc = document.createElement('option')
      asc.value = 'ASC'
      asc.innerText = 'ASC'
    let desc = document.createElement('option')
    desc.value = 'DESC'
    desc.innerText = 'DESC'
    directionSelect.options.add(asc)
    directionSelect.options.add(desc)
    this.coverSortDirectionElement = directionSelect

    const sortAddBtn: HTMLButtonElement = document.createElement('button')
    sortAddBtn.type = 'button'
    sortAddBtn.classList.add('form-control')
    sortAddBtn.innerText = 'Add sort'
    sortAddBtn.addEventListener('click', this.addCoverSort)

    const sortContainer: HTMLDivElement = document.createElement('div')
    sortContainer.id = 'media-sort-container'
    sortContainer.classList.add('d-flex')
    g.insertAdjacentElement('beforebegin', sortContainer)
    this.mediaSortContainer = sortContainer

    const sortAdd: HTMLDivElement = document.createElement('div')
    sortAdd.classList.add('form-inline')
    sortAdd.appendChild(this.coverSortColumnElement)
    sortAdd.appendChild(this.coverSortDirectionElement)
    sortAdd.appendChild(sortAddBtn)

    sortContainer.appendChild(sortAdd)

    this.updatePopoverVisibility()
  }

  private mediaSortContainer: HTMLDivElement
  private activeSorts: ColumnSort[] = []

  private readonly addCoverSort = async () => {
    this.activeSorts.push({
      column: this.coverSortColumnElement.value,
      dir: this.coverSortDirectionElement.value
    })
    
    const sort = htmlToNode(`
      <div class="media-sort pill" id="sort-` + this.coverSortColumnElement.value + `">
        <span>` + this.coverSortColumnElement.selectedOptions[0].innerText + `</span>
        <span class="sort-dir">` + this.coverSortDirectionElement.selectedOptions[0].innerText + `</span>
        <a class="remove-sort">×</a>
      </div>
    `)

    this.updateSortColumnElement()
    sort?.querySelector('.remove-sort').addEventListener('click', this.removeCoverSort)
    sort?.querySelector('.sort-dir').addEventListener('click', this.toggleCoverSortDir)

    this.mediaSortContainer.append(sort)
    this.updateCovers()
  }

  private readonly toggleCoverSortDir: EventListener = async (ev) => {
    const el = ev.target.closest('.media-sort')
    const sortEl = el.querySelector('.sort-dir')
    const newSortDir = sortEl.innerText === 'ASC' ? 'DESC' : 'ASC'
    const col = el.id.substr(5)
    const sortIndex = this.activeSorts.findIndex((s) => s.column === col)
    sortEl.innerText = newSortDir
    this.activeSorts.splice(sortIndex, 1, {
      column: col,
      dir: newSortDir
    })
    this.updateCovers()
  }

  private readonly removeCoverSort: EventListener = (ev): void => {
    const el = ev.target.closest('.media-sort')
    const col = el.id.substr(5)
    this.activeSorts = this.activeSorts.filter(s => s.column !== col)
    el.remove()
    this.updateCovers()
  }

  private readonly updateSortColumnElement = async () => {
    const colDefs = this.Columns.getColumns(mediaTypeSelect.value.toLowerCase())
    let newOpts: HTMLOptionElement[] = []
    colDefs.forEach((colDef) => {
      // Skip columns we can't sort by
      if (Object.hasOwn(colDef, 'orderable') && colDef.orderable === false) {
        return
      }
      // Skip columns we're already sorting by
      if (this.activeSorts.filter((sort) => { return sort.column === colDef.name }).length > 0) {
        return
      }

      let o: HTMLOptionElement = document.createElement('option')
      o.value = colDef.name
      o.innerText = colDef.title

      newOpts.push(o)
    })

    // Delete all options
    this.coverSortColumnElement.innerHTML = ''
    // Add the new set of options
    newOpts.forEach((o) => {
      this.coverSortColumnElement.options.add(o)
    })
  }

  private popoverElement: HTMLDivElement

  private readonly popoverContentTemplate = `
    <div class="popover-content">
      <div class="popover-first-line">
        <span data-field="seasonYear"></span>
        <span data-field="meanScore" class="popover-meanscore"></span>
      </div>
      <span data-field="format"></span>
      <span data-field="studios"></span>
      <div data-field="genres" class="popover-genres"></div><br>
    </div>
  `
  private readonly showPopover: EventListener = (ev): void => {
    this.popoverElement.style.display = 'block'
    computePosition(
      ev.target,
      this.popoverElement,
      {
        placement: 'right',
        middleware: [
          flip(),
          shift({padding: 5}),
        ],
      }
    ).then(({x, y}) => {
      Object.assign(this.popoverElement.style, {
        left: `${x}px`,
        top: `${y}px`,
      });
    })

    const media: Media = this.currentPageData.filter((m) => m.id === parseInt(ev.target.closest('.media').dataset.mediaId))[0]

    this.popoverElement.innerHTML = this.popoverContentTemplate
    this.popoverElement.querySelector('[data-field="seasonYear"]').innerHTML = media.seasonYear ?? ''
    this.popoverElement.querySelector('[data-field="format"]').innerHTML = media.format
    this.popoverElement.querySelector('[data-field="meanScore"]').innerHTML = media.meanScore + "%"
    if (Object.hasOwn(media, 'studios')) {
      this.popoverElement.querySelector('[data-field="studios"]').innerHTML = media.studios.join(', ')
    }
    let genreTxt = ''
    if (media.genres.length > 0) {
      genreTxt = '<span class="pill">' + media.genres.join('</span><span class="pill">') + '</span>'
    }
    this.popoverElement.querySelector('[data-field="genres"]').innerHTML = genreTxt
  }
  private readonly hidePopover = (): void => {
    this.popoverElement.style.display = 'none';
  }
  private readonly loadPopover = (): void => {
    // Can be called when already loaded, shortcircuiting
    if (this.popoverElement instanceof HTMLDivElement) {
      return
    }

    // Create popover element
    this.popoverElement = document.createElement('div')
    this.popoverElement.id = 'media-cover-popover'
    this.popoverElement.innerHTML = 'Here be content'
    document.body.appendChild(this.popoverElement);

    [
      ['mouseenter', this.showPopover],
      ['mouseleave', this.hidePopover],
      ['mouseover', this.showPopover],
      ['mouseout', this.hidePopover],
      ['focus', this.showPopover],
      ['blur', this.hidePopover],
    ].forEach(([event, listener]) => {
      on('#media-container', event, '.media-cover', listener)
    })
  }
  private readonly unloadPopover = (): void => {
    [
      ['mouseenter', this.showPopover],
      ['mouseleave', this.hidePopover],
      ['mouseover', this.showPopover],
      ['mouseout', this.hidePopover],
      ['focus', this.showPopover],
      ['blur', this.hidePopover],
    ].forEach(([event, listener]) => {
      document.querySelector('#media-container')?.removeEventListener(event, listener)
    })
    this.popoverElement.remove()
  }

  public readonly unload = (): void => {
    mediaTypeSelect.removeEventListener('change', this.mediaTypeChangeHandler)
    document.querySelector('.betterlist-table')!.removeEventListener('click', this.copyLinkHandler!)
    delete this.copyLinkHandler
    document.querySelector('.betterlist-table')!.removeEventListener('click', this.copyCodeHandler!)
    delete this.copyCodeHandler
    document.querySelector('.betterlist-table')!.removeEventListener('click', this.activityButtonHandler!)
    delete this.activityButtonHandler
    document.querySelector('.betterlist-table')!.removeEventListener('click', this.spoilerEventListener!)
    delete this.spoilerHandler
    if (this.table !== undefined) {
      this.table.destroy()
      this.table = undefined
    }
    this.tableElement!.remove()

    if (this.popoverElement !== undefined) {
      this.unloadPopover()
    }

    this.currentPageData = []

    // Column filters
    this.Filters.removeEventListener('filter-changed', this.filterChangeHandler)
    this.Filters.abort()
    this.Filters.removeFilters()
    
    loadButton.removeEventListener('click', this.request)

    // Toggle visibility of columns via click
    document.querySelectorAll('.toggle-column').forEach((b) => {
      b.removeEventListener('click', this.colVisibilityHandler)
    })

    console.log('Module BetterList unloaded.')
  }

  private readonly filterChangeHandler = (): void => {
    clearTimeout(this.debouncer)
    this.debouncer = setTimeout(() => {
      if (this.Settings.betterListMode() === 'table') {
        this.table!.draw()
      } else if (this.Settings.betterListMode() === 'cover') {
        this.updateCovers()
      }
    }, 500);
  }

  // Function responsible for showing the total amount of chapters/minutes of the current selection and the user's completion in %
  private readonly statsHandler = (_ev, _settings, json: MediaSearchResult): void => {
    let data: string = ''
    if (mediaTypeSelect.value === 'ANIME' && Object.hasOwn(json, 'total_runtime')) {
      data = json.filtered_runtime.toString() + ' minutes'
      if (json.total_runtime > json.filtered_runtime) {
        data += ' (filtered from ' + json.total_runtime.toString() + ' minutes)'
      }
    } else if (mediaTypeSelect.value === 'MANGA' && Object.hasOwn(json, 'total_episodes')) {
      data = json.filtered_episodes.toString() + ' chapters, ' + json.filtered_volumes.toString() + ' volumes'
      if (json.total_episodes > json.filtered_episodes) {
        data += ' (filtered from ' + json.total_episodes.toString() + ' chapters, ' + json.total_volumes.toString() + ' volumes)'
      }
    }

    let completion = ''
    if (userNameField.value.length > 0 && Object.hasOwn(json, 'total_completed')) {
      completion = (Math.floor(json.total_completed) / json.recordsTotal * 100).toFixed(2) + '% Completed, '
    }

    document.querySelector('#stats')!.innerHTML = completion  + data
  }

  // Function that adds the filter values to the data that will get sent to the API
  private readonly getParams = (params, settings): any => {
    for (let i = 0; i < params.columns.length; ++i) {
      // Get rid of unneeded default params
      delete params.columns[i].orderable
      delete params.columns[i].searchable
      delete params.columns[i].data
      delete params.columns[i].search
      // Set visibility for the backend
      if (settings !== null) {
        params.columns[i].visible = settings.aoColumns.filter((c: ConfigColumnDefsSingle) => c.name === params.columns[i].name)[0].bVisible
      }
    }

    // Translate column number into name so we don't have to do it in the backend
    if (Object.hasOwn(params, 'order')) {
      params.order.forEach((o, i) => {
        if (typeof o.column === "number") {
          params.order[i].column = params.columns[o.column].name
        }
      })
    }

    params.userName = userNameField.value
    params.mediaType = mediaTypeSelect.value

    // Get the values of the filters
    const filterValues = this.Filters.getFilterParams()
    if (JSON.stringify(filterValues) !== '{"and":{}}') {
      params.filter = filterValues
    }

    delete params.search

    return params
  }

  private readonly getPageforCovers = async () => {
    let data = {
      columns: [],
      start: this.coverCurPage === 1 ? 0 : (this.coverCurPage - 1) * this.coverBatchSize,
      length: this.coverBatchSize,
      order: this.activeSorts
    }
    let labelProperty: string
    switch (mediaTypeSelect.value) {
      case "ANIME":
      case "MANGA":
        labelProperty = "title"
        data.columns = [
          {name: "title", visible: true},
          {name: "id", visible: true},
          {name: "status", visible: true},
          {name: "seasonYear", visible: true},
          {name: "meanScore", visible: true},
          {name: "format", visible: true},
          {name: "genres", visible: true},
          {name: "studios", visible: true}
        ]
        break;
      case "CHARACTER":
      case "STAFF":
        labelProperty = "nameFull"
        data.columns = [
          {name: "nameFull", visible: true},
          {name: "id", visible: true}
        ]
        break;
    }

    const params = this.getParams(data, null)
    let response: Response
    response = await this.AniTools.fetch('/', {
      method: 'POST',
      body: JSON.stringify(params),
      signal: this.abortController.signal
    })

    const json = await response?.json()
    // TODO: Add to the set since all of them are visible or don't fill at all since who's gonna need the challenge code
    // and activity buttons in cover mode
    this.currentPageData = json.data    

    json.data.forEach((m) => {
      let mediaCard: HTMLDivElement = this.mediaTemplateElement.content.cloneNode(true) as HTMLDivElement
      mediaCard.querySelector('.media').dataset.mediaId = m.id
      const mediaLink = "https://anilist.co/" + mediaTypeSelect.value.toLowerCase() + '/' + m.id
      mediaCard.querySelector('.media-link')!.href = mediaLink
      mediaCard.querySelector('.media-title')!.href = mediaLink
      mediaCard.querySelector('.media-title')!.innerText = m[labelProperty]
      mediaCard.querySelector('.media-cover')!.src = m.coverImage
      let statusClass = Object.hasOwn(m, 'status') && m.status !== null ? m.status.toLowerCase() : null
      if (statusClass !== null) {
        mediaCard.querySelector('.media-list-status')?.classList.add(statusClass)
      }
      document.querySelector('#media-container')?.insertAdjacentElement('beforeend', mediaCard.querySelector('.media'))
    })
    // Only observe the last element if there's more to be loaded
    if (json.recordsFiltered > this.coverCurPage * this.coverBatchSize) {
      this.coverScrollObserver.observe(document.querySelector('#media-container .media:last-child')!)
    }
  }

  private readonly updatePopoverVisibility = async (): Promise<void> => {
    switch (mediaTypeSelect.value) {
      case "ANIME":
      case "MANGA":
        this.loadPopover()
        break;
      case "CHARACTER":
      case "STAFF":
        this.unloadPopover()
        break;
    }
  }

  private readonly updateCovers = async (): Promise<void> => {
    this.abortController && this.abortController.abort()
    this.abortController = new AbortController()

    this.coverCurPage = 1
    document.querySelector('#media-container')!.innerHTML = ''

    this.updatePopoverVisibility()
    this.updateSortColumnElement()

    await this.getPageforCovers()
  }

  // Function that updates or creates the DataTables instance
  private readonly updateTable = async (): Promise<void> => {
    if (this.table !== undefined) {
      this.table.ajax.reload()

      return
    }

    const colDefs = this.Columns.getColumns(mediaTypeSelect.value.toLowerCase())
    const options = {
      serverSide: true,
      ajax: async (data, callback, settings) => {
        this.abortController && this.abortController.abort()
        this.abortController = new AbortController()

        const params = this.getParams(data, settings)
        let response: Response
        try {
          response = await this.AniTools.fetch('/', {
            method: 'POST',
            body: JSON.stringify(params),
            signal: this.abortController.signal
          })
        } catch (error) {
          callback({
            data: [],
            recordsTotal: 0,
            recordsFiltered: 0
          })
          return
        }

        const json = await response?.json()
        this.currentPageData = json.data
        callback(json)
      },
      processing: true,
      paging: true,
      stateSave: true,
      pageLength: 100,
      pagingType: 'simple_numbers',
      fixedHeader: true,
      autoWidth: true,
      info: true,
      colReorder: true,
      search: {
        regex: true
      },
      dom: "<'row'i<'#stats'>>" +
           '<tr>' +
           "<'row dt-bottom'lp>",
      initComplete: function () {
        document.querySelector('.dt-length')!.classList.add('form-inline')
        document.querySelector('.dt-length .dt-input')!.classList.add('form-control')
      },
      columns: colDefs,
    }

    /* The column rowNum can't be sorted by, manually tell DataTables to sort by the column after that */
    if (colDefs[0].name === 'rowNum') {
      options.order = [1, 'asc']
    }

    // The table element needs an ID because DataTables uses it as part of the key under which is stores the table state
    // If the id was static it would cause errors when changing media types
    this.tableElement!.id = 'betterlist-' + mediaTypeSelect.value
    this.table = new DataTable(this.tableElement!, options)
    enablePageJump(this.table)

    // Let DataTables update the completion and total count info on top of the table
    this.table.on('xhr.dt', this.statsHandler)
  }

  private readonly mediaTypeChangeHandler = async (): Promise<void> => {
    if (this.table !== undefined) {
      this.table.destroy()
      this.table = undefined
    }
    localStorage.setItem('mediaType', mediaTypeSelect.value)
    if (this.Settings.betterListMode() === 'table') {
      this.tableElement!.innerHTML = ''
    } else if (this.Settings.betterListMode() === 'cover') {
      document.querySelector('#media-container')!.innerHTML = ''
      this.activeSorts = []
      this.mediaSortContainer.querySelectorAll('.media-sort').forEach(s => s.remove())
    }

    await this.request()
  }

  private readonly activityButtonEventListener: EventListener = async (e): Promise<void> => {
    if (this.curUserInfo !== undefined) {
      await this.ActivityLister.getActivities(this.curUserInfo.id, e.target.dataset.id)
    }
  }

  private readonly copyLinkEventListener: EventListener = async (e) => {
    if (navigator.clipboard !== undefined) {
      await navigator.clipboard.writeText(e.target.innerText)
    }
  }

  private readonly copyCodeEventListener: EventListener = async (e) => {
    const media = this.currentPageData.filter((m) => m.id === parseInt(e.target.dataset.id))[0]
    let title = media.title
    if (this.Settings.copyCodeLanguage() === 'english') {
      title = media.titleEngRom
    }
    if (navigator.clipboard !== undefined) {
      let firstLine = 'https://anilist.co/' + mediaTypeSelect.value.toLowerCase() + '/' + media.id.toString()
      if (!this.Settings.shouldUseEmbedsForCodeCopy()) {
        firstLine = '[' + title + '](' + firstLine + ')'
      }
      await navigator.clipboard.writeText(firstLine + '\r\nStart: ' + (media.started ?? 'YYYY-MM-DD') + ' Finish: ' + (media.completed ?? 'YYYY-MM-DD'))
    }
  }
}

export default BetterList
