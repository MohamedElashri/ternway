"""Check native WebKit layout and record the surfaces exercised by the suite."""

import time

from native_sidebar_review import painted_layout
from native_ui_review import activate_by_keyboard, select_preference
from native_workspace_actions_review import press_key


LIBRARY_PAGES = ('keys', 'forwarding', 'snippets', 'monitor', 'hosts')
CONNECTED_VIEWS = ('terminal', 'files', 'dashboard', 'logs', 'processes', 'services', 'disk', 'network',
                   'docker', 'packages', 'cron', 'tunnels', 'accounts', 'commands', 'administration')


def assert_layout(h, selector, page):
    result = h['execute'](r"""
        const scope = document.querySelector(arguments[0]);
        const problems = [];
        const viewport = {width: innerWidth, height: innerHeight,
            fontSize: parseFloat(getComputedStyle(document.documentElement).fontSize)};
        const describe = el => el.getAttribute('aria-label') || el.getAttribute('data-action') ||
            el.getAttribute('name') || el.getAttribute('class') || el.tagName;
        const centerHit = control => {
            const rect = control.getBoundingClientRect();
            return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        };
        const scrollPastStickyControl = (control, hit) => {
            let sticky = hit;
            while (sticky && sticky !== scope && getComputedStyle(sticky).position !== 'sticky') sticky = sticky.parentElement;
            if (!sticky || sticky === scope) return hit;
            let scrollport = sticky.parentElement;
            while (scrollport && scrollport.contains(control)) {
                if (/^(auto|scroll)$/.test(getComputedStyle(scrollport).overflowY) && scrollport.scrollHeight > scrollport.clientHeight) {
                    const saved = scrollport.scrollTop;
                    const port = scrollport.getBoundingClientRect();
                    const cover = sticky.getBoundingClientRect();
                    const button = control.getBoundingClientRect();
                    const center = cover.top < (port.top + port.bottom) / 2
                        ? (cover.bottom + port.bottom) / 2 : (port.top + cover.top) / 2;
                    scrollport.scrollTop += (button.top + button.bottom) / 2 - center;
                    const result = centerHit(control);
                    scrollport.scrollTop = saved;
                    return result;
                }
                if (scrollport === scope) break;
                scrollport = scrollport.parentElement;
            }
            return hit;
        };
        const scrollPastTableScrollbar = (control, hit) => {
            if (!hit?.matches('.table-scroll') || !hit.contains(control) || hit.scrollWidth <= hit.clientWidth) return hit;
            const button = control.getBoundingClientRect();
            const port = hit.getBoundingClientRect();
            if (port.bottom - (button.top + button.bottom) / 2 > 24) return hit;
            const saved = hit.scrollTop;
            hit.scrollTop += 24;
            const result = centerHit(control);
            hit.scrollTop = saved;
            return result;
        };
        const intentional = '.table-scroll, .tool-table-scroll, .breadcrumbs, .file-tab-strip, ' +
            '.subnav-tabs, .hosts-workspace-grid, .hosts-group-grid, .term-tab-list, [data-tab-scroll]';
        const bounds = scope?.getBoundingClientRect();
        if (!bounds?.width || !bounds.height) {
            return {viewport, controls: 0, problems: ['surface is missing or hidden']};
        }
        if (bounds.left < -1 || bounds.top < -1 || bounds.right > innerWidth + 1 || bounds.bottom > innerHeight + 1) {
            problems.push(`surface outside the viewport (${bounds.left}, ${bounds.top}, ${bounds.right}, ${bounds.bottom})`);
        }
        if (scope.scrollWidth > scope.clientWidth + 1) {
            problems.push(`page width ${scope.clientWidth}, scroll width ${scope.scrollWidth}`);
        }
        let controls = 0;
        const buttons = {enabled: 0, named: 0, hitTested: 0, reachedByScrolling: 0};
        for (const control of scope.querySelectorAll('button, input, select, textarea, summary, [role="option"], [role="menuitem"]')) {
            const rect = control.getBoundingClientRect();
            if (!rect.width || !rect.height || getComputedStyle(control).visibility !== 'visible') continue;
            const collapsed = control.closest('details:not([open])');
            if (collapsed && !collapsed.querySelector(':scope > summary')?.contains(control)) continue;
            controls++;
            if (control.matches('button, [role="option"], [role="menuitem"]') &&
                !control.matches(':disabled, [aria-disabled="true"]')) {
                buttons.enabled++;
                const labelledBy = (control.getAttribute('aria-labelledby') || '').split(/\s+/)
                    .map(id => document.getElementById(id)?.textContent || '').join(' ');
                if ([control.getAttribute('aria-label'), labelledBy, control.innerText, control.title].some(value => value?.trim())) {
                    buttons.named++;
                } else {
                    problems.push(`${describe(control)} button has no accessible name`);
                }
                let fullyVisible = rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
                for (let parent = control.parentElement; fullyVisible && parent; parent = parent.parentElement) {
                    const box = parent.getBoundingClientRect();
                    const style = getComputedStyle(parent);
                    const left = box.left + parent.clientLeft;
                    const top = box.top + parent.clientTop;
                    if ((style.overflowX !== 'visible' && (rect.left < left - 1 || rect.right > left + parent.clientWidth + 1)) ||
                        (style.overflowY !== 'visible' && (rect.top < top - 1 || rect.bottom > top + parent.clientHeight + 1))) {
                        fullyVisible = false;
                    }
                    if (parent === scope) break;
                }
                if (fullyVisible) {
                    buttons.hitTested++;
                    let hit = centerHit(control);
                    if (!control.contains(hit)) {
                        hit = scrollPastStickyControl(control, hit);
                        if (!control.contains(hit)) hit = scrollPastTableScrollbar(control, hit);
                        if (control.contains(hit)) buttons.reachedByScrolling++;
                        else problems.push(`${describe(control)} button covered by ${hit ? describe(hit) : 'viewport edge'}`);
                    }
                }
            }
            for (let parent = control.parentElement; parent; parent = parent.parentElement) {
                const overflow = getComputedStyle(parent).overflowX;
                if (parent.matches(intentional) && /^(auto|scroll)$/.test(overflow)) break;
                if (overflow !== 'visible' || parent === scope) {
                    const left = parent.getBoundingClientRect().left + parent.clientLeft;
                    if (rect.left < left - 1 || rect.right > left + parent.clientWidth + 1) {
                        problems.push(`${describe(control)} clipped by ${describe(parent)}`);
                        break;
                    }
                }
                if (parent === scope) break;
            }
            if (getComputedStyle(control).opacity !== '0') {
                for (let parent = control.parentElement; parent; parent = parent.parentElement) {
                    const overflow = getComputedStyle(parent).overflowY;
                    const top = parent.getBoundingClientRect().top + parent.clientTop;
                    if (/^(auto|scroll)$/.test(overflow)) {
                        // Content below the fold is reachable through the scrollport.
                        const contentTop = top - parent.scrollTop;
                        if (rect.top < contentTop - 1 || rect.bottom > contentTop + parent.scrollHeight + 1) {
                            problems.push(`${describe(control)} outside vertical scroll range of ${describe(parent)} ` +
                                `(${rect.top - contentTop} to ${rect.bottom - contentTop} in ${parent.scrollHeight}px)`);
                        }
                        break;
                    }
                    if ((overflow !== 'visible' || parent === scope) &&
                        (rect.top < top - 1 || rect.bottom > top + parent.clientHeight + 1)) {
                        problems.push(`${describe(control)} vertically clipped by ${describe(parent)}`);
                        break;
                    }
                    if (parent === scope) break;
                }
            }
            if (control.matches('button:is(.button, .workspace-nav-link, .subnav-tab)')) {
                const text = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
                for (let node; (node = text.nextNode());) {
                    if (!node.textContent.trim()) continue;
                    const range = document.createRange();
                    range.selectNodeContents(node);
                    if ([...range.getClientRects()].some(box => box.width &&
                        (box.left < rect.left - 1 || box.right > rect.right + 1))) {
                        problems.push(`${describe(control)} label exceeds its button width`);
                        break;
                    }
                }
            }
        }
        return {viewport, controls, buttons, problems, size: {width: scope.clientWidth, height: scope.clientHeight,
            scrollWidth: scope.scrollWidth, scrollHeight: scope.scrollHeight}};
    """, selector, idempotent=True)
    h['layout_checks'].append({'surface': page, 'selector': selector, **result})
    if result['problems']:
        h['screenshot'](f'layout-{len(h["layout_checks"]):03d}-{page}.png')
    assert not result['problems'], (page, result)


def resize(h, width, height):
    h['request']('POST', f"/session/{h['session']}/window/rect", {'width': width, 'height': height})
    painted_layout(h, lambda: h['read']('return Math.abs(innerWidth - arguments[0]) <= 16;', width),
                  f'workspace resized to {width}px')


def set_text_size(h, size):
    h['click']('.workspace-global-settings')
    h['click']('[data-settings-page="appearance"]')
    select_preference(h, 'interface-text-size', size)
    h['wait'](lambda: h['read']("""
        return Math.abs(parseFloat(getComputedStyle(document.documentElement).fontSize) - arguments[0]) < 0.1;
    """, 16 * int(size) / 100), 'page layout text size applies')
    h['click']('.modal-settings [data-action="close-modal"]')
    painted_layout(h, lambda: not h['shown']('.modal-settings'), 'page is repainted after closing Settings')


def workspace_shell(h):
    assert_layout(h, '.workspace-header', 'workspace-header')
    # The resize handle intentionally straddles the outer rail edge.
    rail = next(selector for selector in ('.management-rail', '.compact-library', '.server-rail-flyout')
                if h['shown'](selector))
    assert_layout(h, rail, 'connection-sidebar')


def set_zoom(h, scale, width):
    revision = h['invoke']('load_config')['revision']
    h['invoke']('save_config_settings', profile=None, expectedRevision=revision,
                updates=[{'key': 'interface-scale', 'values': [scale] if scale else []}])
    painted_layout(h, lambda: h['read']('return Math.abs(innerWidth - arguments[0]) <= 2;', width),
                  f'workspace viewport is {width}px after zoom')


def review_library(h):
    rect = h['request']('GET', f"/session/{h['session']}/window/rect")
    links = h['read']("""
        return [...document.querySelectorAll('.management-rail [data-library-page]')].map(link => link.dataset.libraryPage);
    """)
    assert set(links) == set(LIBRARY_PAGES), links

    def pages(activate):
        workspace_shell(h)
        for page in LIBRARY_PAGES:
            link = f'.server-rail [data-library-page="{page}"]'
            activate(link)
            painted_layout(h, lambda: h['shown'](link + '[aria-current="page"]'), page)
            assert_layout(h, '.content-area', page)

    pages(h['click'])
    resize(h, 640, 480)
    set_text_size(h, '130')
    pages(h['click'])
    for dialog in ('library-profiles', 'workspace-library', 'open-desktop-screen', 'open-ftps', 'add-server'):
        h['click'](f'[data-action="{dialog}"]')
        painted_layout(h, lambda: h['shown']('.modal'), dialog)
        assert_layout(h, '.modal', dialog)
        h['click']('.modal [data-action="close-modal"]')

    set_zoom(h, '2', 320)
    pages(lambda selector: activate_by_keyboard(h, selector))
    activate_by_keyboard(h, '[aria-label="Open workspace"]')
    painted_layout(h, lambda: h['shown']('.workspace-menu [data-action="new-workspace-window"]'),
                  'workspace launcher opens at maximum zoom')
    assert_layout(h, '.workspace-menu', 'workspace-launcher-menu')
    press_key(h, '\ue00c')
    activate_by_keyboard(h, '[data-action="command-search"]')
    painted_layout(h, lambda: h['shown']('.palette [role="option"]'), 'command palette has results at maximum zoom')
    assert_layout(h, '.palette', 'command-palette')
    press_key(h, '\ue013')
    h['wait'](lambda: h['read']("""
        const results = document.querySelector('#palette-results');
        const last = results.lastElementChild;
        const bounds = results.getBoundingClientRect();
        const option = last.getBoundingClientRect();
        return last.getAttribute('aria-selected') === 'true' && results.scrollTop > 0 &&
            option.top >= bounds.top - 1 && option.bottom <= bounds.bottom + 1;
    """), 'keyboard navigation scrolls the final palette result into view')
    h['screenshot']('layout-command-palette-max-zoom.png')
    press_key(h, '\ue00c')
    activate_by_keyboard(h, '.hosts-create [data-action="add-server"]')
    painted_layout(h, lambda: h['shown']('.modal-server'), 'new connection opens at 200% zoom')
    assert_layout(h, '.modal-server', 'new-connection-max-zoom')
    activate_by_keyboard(h, '.modal-server .connection-options:has([name="notes"]) > summary')
    painted_layout(h, lambda: h['shown']('.modal-server .connection-options[open] [name="notes"]'),
                  'connection options are expanded')
    assert_layout(h, '.modal-server', 'new-connection-expanded-options')
    activate_by_keyboard(h, '.modal-server .close-button')
    set_zoom(h, None, 640)
    set_text_size(h, '100')
    resize(h, rect['width'], rect['height'])
    h['check']('Hosts, Keys, Port forwarding, Snippets, Server monitor and library dialogs fit at 640px with 130% text')
    h['check']('Hosts and New SSH connection actions fit at 130% text and 200% zoom')


def review_connected(h):
    rect = h['request']('GET', f"/session/{h['session']}/window/rect")
    actual = h['read']("""
        const primary = document.querySelectorAll('.workspace-primary-views [data-view]');
        const tools = document.querySelector('.workspace-tools + template').content.querySelectorAll('[data-view]');
        return [...primary, ...tools].map(button => button.dataset.view);
    """)
    assert set(actual) == set(CONNECTED_VIEWS), actual

    def view(page, scope, keyboard=False):
        if keyboard:
            if not h['shown'](f'.workspace-nav [data-view="{page}"]'):
                activate_by_keyboard(h, '.workspace-tools')
                if page == 'processes':
                    assert_layout(h, '.workspace-menu', 'server-tools-menu')
            activate_by_keyboard(h, f'[data-view="{page}"]')
        else:
            h['select_server_view'](page)
        painted_layout(h, lambda: h['read']("""
            const active = '[data-view="' + arguments[0] + '"][aria-current="page"]';
            return (!!document.querySelector('.workspace-nav ' + active) || !!document.querySelector(
                '.workspace-tools + template')?.content.querySelector(active) ||
                (arguments[0] === 'files' && !!document.querySelector('.workspace-nav [data-action="dock-files"][aria-pressed="true"]'))) &&
                !document.querySelector('.content-area .view-loading');
        """, page), f'{page} view is ready')
        if page == 'administration':
            h['wait'](lambda: h['shown']('.inline-tier3-form'), 'fixture firewall rule form is ready')
        assert_layout(h, scope, page)
        assert_layout(h, '.workspace-nav', f'{page}-navigation')

    workspace_shell(h)
    for page in CONNECTED_VIEWS:
        view(page, '.content-area')
    resize(h, 640, 480)
    set_text_size(h, '130')
    workspace_shell(h)
    for page in CONNECTED_VIEWS:
        view(page, '.content-area')
    review_tool_tabs(h, view)
    view('processes', '.content-area')
    h['click']('.workspace-nav [aria-label="Server tools"]')
    h['wait'](lambda: h['shown']('.workspace-menu [data-view="processes"]'), 'Tools menu opens over Processes')
    time.sleep(5.2)  # Cross a full automatic refresh interval with the menu open.
    assert h['shown']('.workspace-menu [data-view="processes"]'), 'automatic refresh leaves the Tools menu open'
    press_key(h, '\ue00c')
    set_zoom(h, '2', 320)
    workspace_shell(h)
    assert h['read']("""
        return [...document.querySelectorAll('.workspace-primary-views .workspace-nav-link')]
            .every(button => button.getAttribute('aria-label') && button.title);
    """), 'primary server icons keep accessible labels and tooltips at maximum zoom'
    for page in CONNECTED_VIEWS:
        view(page, '.content-area', keyboard=True)
        if page == 'terminal':
            h['screenshot']('layout-remote-terminal-max-zoom.png')

    def compact_dock_controls(position):
        painted_layout(h, lambda: h['shown'](f'.dock-files.dock-{position}'), f'Files are docked {position} at maximum zoom')
        assert h['shown']('.workspace-dock-short'), 'Dock retains a text label at maximum zoom'
        controls = h['read']("""
            return [...document.querySelectorAll(
                '.terminal-dock .terminal-session-controls button, .terminal-dock .term-tab.active .term-tab-close, .workspace-dock-layout, .operation-cancel'
            )].map(button => {
                const rect = button.getBoundingClientRect();
                return {label: button.getAttribute('aria-label'),
                    reachable: button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))};
            });
        """)
        assert len(controls) >= 5 and all(button['reachable'] for button in controls), (position, controls)
        assert h['read']("""
            const terminal = document.querySelector('.terminal-dock');
            return terminal.querySelector('.terminal-surface').getBoundingClientRect().bottom
                <= terminal.getBoundingClientRect().bottom;
        """), f'the {position} terminal surface stays inside its pane'

    view('terminal', '.content-area', keyboard=True)
    activate_by_keyboard(h, '.workspace-nav [data-action="dock-files"]')
    compact_dock_controls('right')
    activate_by_keyboard(h, '.workspace-nav [aria-label="Dock layout"]')
    activate_by_keyboard(h, '.workspace-menu [data-action="dock-position"]')
    compact_dock_controls('bottom')
    activate_by_keyboard(h, '.terminal-dock [data-action="find-terminal"]')
    painted_layout(h, lambda: h['shown']('.terminal-search input'), 'Find opens in the stacked dock')
    assert h['read']("""
        const search = document.querySelector('.terminal-search').getBoundingClientRect();
        return search.top >= 0 && search.bottom <= innerHeight;
    """), 'all Find controls fit in the viewport'
    press_key(h, '\ue00c')
    h['screenshot']('layout-stacked-dock-max-zoom.png')
    activate_by_keyboard(h, '.workspace-nav [aria-label="Dock layout"]')
    activate_by_keyboard(h, '.workspace-menu [data-action="dock-position"]')
    activate_by_keyboard(h, '.workspace-nav [data-view="terminal"]')
    set_zoom(h, None, 640)
    resize(h, 850, 640)
    view('files', '.content-area')
    h['click']('.workspace-nav [data-action="dock-files"]')
    painted_layout(h, lambda: h['shown']('.dock-files [data-file-drop]'), 'Files and Terminal are docked')
    assert_layout(h, '.dock-main', 'files-docked')
    assert_layout(h, '.workspace-nav', 'files-docked-navigation')
    for page in CONNECTED_VIEWS[1:]:
        if page == 'files':
            continue
        view(page, '.dock-main')
    h['click']('.workspace-nav [data-action="toggle-dock"]')
    h['select_server_view']('terminal')
    set_text_size(h, '100')
    resize(h, rect['width'], rect['height'])
    h['check']('all connected views and docked tool panes keep navigation and controls in bounds with enlarged text')


def review_tool_tabs(h, view):
    def tabs(attribute):
        names, original = h['read']("""
            const tabs = [...document.querySelectorAll('[' + arguments[0] + ']')];
            const name = tab => tab.getAttribute(arguments[0]);
            return [tabs.map(name), name(tabs.find(tab => tab.classList.contains('active')))];
        """, attribute)
        assert len(names) >= 2 and original in names, (attribute, names, original)
        for name in names:
            selector = f'[{attribute}="{name}"]'
            h['click'](selector)
            painted_layout(h, lambda: h['shown'](selector + '.active') and not h['shown'](
                '.content-area :is(.view-loading, .collection-loading)'), name)
            assert_layout(h, '.content-area', f'{attribute.removeprefix("data-")}-{name}')
        h['click'](f'[{attribute}="{original}"]')

    for page, attribute in (('logs', 'data-logs-source'), ('disk', 'data-disk-tab'), ('docker', 'data-container-platform-tab'),
                            ('accounts', 'data-account-tab'), ('administration', 'data-administration-tab')):
        view(page, '.content-area')
        tabs(attribute)
        if page == 'docker':
            h['click']('[data-container-platform-tab="runtime"]')
            painted_layout(h, lambda: h['shown']('[data-docker-tab]'), 'container resource tabs are ready')
            tabs('data-docker-tab')


def review_quick_terminal(h):
    path = f"/session/{h['session']}/window"
    original = h['request']('GET', path)
    h['invoke']('toggle_quick_terminal')
    quick = h['wait'](lambda: next((handle for handle in h['request']('GET', path + '/handles')
                                    if handle != original), None), 'Quick Terminal opens in a native window')
    try:
        h['request']('POST', path, {'handle': quick})
        painted_layout(h, lambda: h['shown']('.quick-shell [data-terminal-surface]'), 'Quick Terminal is painted')
        assert_layout(h, '.quick-shell', 'quick-terminal')
        assert_layout(h, '.quick-shell [data-terminal-surface]', 'quick-terminal-surface')
    finally:
        h['request']('POST', path, {'handle': original})
        h['invoke']('plugin:window|destroy', label='quick')
        h['wait'](lambda: quick not in h['request']('GET', path + '/handles'), 'Quick Terminal test window closes')
    h['check']('Quick Terminal layout fits its separate native window')
