"""Exercise native buttons and verify their effects against disposable fixtures."""

import select
import socket
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from native_page_layout_review import resize, set_text_size
from native_sidebar_review import painted_layout


def prepare_local_files(h):
    directory = h['root'] / 'local-files'
    directory.mkdir()
    for index in range(20):
        (directory / f'folder-{index:02}').mkdir()
    (directory / 'folder-00' / 'fixture.txt').write_text('Local file fixture\n')
    # Redirect only the default listing. Explicit navigation uses native paths as sent.
    h['execute']("""
        const fixture = arguments[0];
        const original = window.fetch;
        window.fetch = (input, options) => {
            if (typeof input === 'string' && input.startsWith('ipc:') && new URL(input).pathname === '/list_local_files') {
                const args = JSON.parse(options.body);
                if (args.path == null) return original(input, {...options, body: JSON.stringify({...args, path: fixture})});
            }
            return original(input, options);
        };
    """, str(directory))


def choose(h, form, field, value):
    picker = f'{form} .custom-select:has(select[name="{field}"])'
    h['click'](f'{picker} .custom-select-trigger')
    h['click'](f'{picker} [data-value="{value}"]')
    assert h['read']('return document.querySelector(arguments[0]).value === arguments[1];',
                     f'{picker} select', value), (field, value)


def close_dialog(h):
    h['click']('.backdrop .modal-head [data-action="close-modal"]')
    painted_layout(h, lambda: not h['shown']('.backdrop .modal'), 'dialog closes')


def cancel_confirmation(h, expected):
    h['wait'](lambda: h['shown']('.app-dialog'), 'action requests confirmation')
    assert h['read']("return document.querySelector('.app-dialog').textContent.includes(arguments[0]);", expected), expected
    h['check_layout']('.app-dialog', 'remote-action-confirmation')
    h['click']('.app-dialog [data-action="cancel-app-dialog"]:not(.close-button)')
    h['wait'](lambda: not h['shown']('.app-dialog'), 'action confirmation cancels')


def remote_desktop(h):
    click, read = h['click'], h['read']
    form = '[data-form="desktop-screen"]'
    route = f'{form} .custom-select:has(select[name="serverId"])'
    gateway = f'{route} [data-value="rd-gateway"]'

    def open_routes():
        click(f'{route} .custom-select-trigger')
        h['wait'](lambda: h['shown'](gateway), 'route choices are visible')

    click('[data-action="open-desktop-screen"]')
    open_routes()
    assert read('return document.querySelector(arguments[0]).disabled;', gateway), 'VNC must disable the gateway route'
    click(f'{route} .custom-select-trigger')
    choose(h, form, 'protocol', 'rdp')
    assert read("return document.querySelector('[data-form=desktop-screen] [name=port]').value === '3389';")
    open_routes()
    assert not read('return document.querySelector(arguments[0]).disabled;', gateway), 'RDP must enable the gateway button'
    click(gateway)
    h['wait'](lambda: h['shown']('[data-desktop-route="gateway"] [name="gatewayEndpoint"]'), 'gateway controls appear')
    h['check_layout']('.modal-desktop-screen', 'rdp-gateway-form')
    choose(h, form, 'protocol', 'vnc')
    assert read("""
        const form = document.querySelector('[data-form=desktop-screen]');
        const route = form.elements.namedItem('serverId');
        return route.value === '' && route.closest('.custom-select').querySelector('.custom-select-label').textContent === 'Direct TLS'
            && form.dataset.desktopRoute === 'standard' && form.elements.namedItem('port').value === '5900';
    """), 'VNC restores Direct TLS and its default port'
    open_routes()
    assert read('return document.querySelector(arguments[0]).disabled;', gateway), 'VNC must disable the gateway button again'
    click(f'{route} .custom-select-trigger')
    with socket.socket() as unavailable:
        unavailable.bind(('127.0.0.1', 0))
        h['type_into'](f'{form} [name="host"]', '127.0.0.1')
        h['type_into'](f'{form} [name="port"]', str(unavailable.getsockname()[1]))
        click(f'{form} button[type="submit"]')
        h['wait'](lambda: read("""
            const form = document.querySelector('[data-form=desktop-screen]');
            return form?.querySelector('[role=status]')?.textContent.toLowerCase().includes('refused')
                && !form.querySelector('button[type=submit]').disabled;
        """), 'VNC Connect reports the loopback failure and allows a retry')
        h['check_layout']('.modal-desktop-screen', 'vnc-connection-failed')
    click('[data-action="open-proxmox-console"]')
    h['wait'](lambda: h['shown'](f'{form} [name="vmid"]'), 'Proxmox form opens')
    h['check_layout']('.modal-desktop-screen', 'proxmox-console-form')
    close_dialog(h)
    h['check']('Remote Desktop protocol, gateway and Proxmox buttons update their forms through live user input')


def ftps(h):
    with TemporaryDirectory(prefix='ftps-', dir=h['root']) as directory:
        review_ftps(h, Path(directory))


def review_ftps(h, directory):
    click, wait, fill = h['click'], h['wait'], h['type_into']
    subprocess.run(['/usr/bin/openssl', 'req', '-x509', '-nodes', '-newkey', 'rsa:2048',
                    '-keyout', 'key.pem', '-out', 'cert.pem', '-days', '1',
                    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
                   cwd=directory, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, check=True)
    upload = directory / 'uploaded fixture.txt'
    download = directory / 'downloaded fixture.txt'
    upload.write_bytes(b'FTPS upload fixture\x00\xff')
    cert = str(directory / 'cert.pem')
    # Keep the actual FTPS commands on native IPC. Substitute only chooser results.
    h['execute']("""
        const [cert, upload, download] = arguments;
        let openCount = 0;
        const original = window.fetch;
        window.__ternwayFtpsFetch = original;
        window.fetch = (input, options) => {
            const url = new URL(typeof input === 'string' ? input : input.url);
            const command = decodeURIComponent(url.pathname.slice(1));
            if (url.protocol !== 'ipc:' || !['plugin:dialog|open', 'plugin:dialog|save'].includes(command)) {
                return original(input, options);
            }
            const path = command === 'plugin:dialog|save' ? download : [cert, upload][openCount++];
            return Promise.resolve(new Response(JSON.stringify(path), {headers: {
                'Content-Type': 'application/json', 'Tauri-Response': 'ok',
            }}));
        };
    """, cert, str(upload), str(download))
    try:
        for mode in ('explicit', 'implicit'):
            with subprocess.Popen([sys.executable, 'tests/fixtures/ftps_server.py', str(directory), mode],
                                  stdout=subprocess.PIPE, text=True) as peer:
                try:
                    assert select.select([peer.stdout], [], [], 10)[0], 'loopback FTPS fixture did not start'
                    port = int(peer.stdout.readline())
                    click('[data-action="open-ftps"]')
                    form = '[data-form="ftps"]'
                    for field, value in {'host': '127.0.0.1', 'port': str(port), 'username': 'qa',
                                         'password': 'fixture:pass"word'}.items():
                        fill(f'{form} [name="{field}"]', value)
                    choose(h, form, 'tls', mode)
                    if mode == 'explicit':
                        click('[data-action="ftps-choose-ca"]')
                        wait(lambda: h['read']('return document.querySelector("[name=caFile]").value === arguments[0];', cert),
                             'FTPS CA choice fills the certificate path')
                    else:
                        fill(f'{form} [name="caFile"]', cert)
                    assert h['read']('return document.querySelector("[name=password]").value === arguments[0];',
                                     'fixture:pass"word'), 'the FTPS form retains the typed password before Connect'
                    click(f'{form} [type="submit"]')

                    def connected():
                        error = h['read']("return document.querySelector('.modal-ftps [role=alert]')?.textContent;")
                        assert not error, f'{mode} FTPS Connect failed: {error}'
                        return h['shown']('[data-action="ftps-download"][data-ftps-path="/read me.txt"]')

                    wait(connected, f'{mode} FTPS shows files from the TLS peer')
                    h['check_layout']('.modal:has(.ftps-browser)', f'ftps-{mode}-browser')
                    assert h['read']("return document.querySelector('.ftps-browser [aria-label=\"Parent folder\"]').disabled;")
                    click('[aria-label="Refresh FTPS folder"]')
                    wait(lambda: h['shown']('[aria-label="Refresh FTPS folder"]:not(:disabled)'), 'FTPS refresh completes')
                    assert h['shown']('[data-action="ftps-download"][data-ftps-path="/read me.txt"]')
                    if mode == 'explicit':
                        click('[data-action="ftps-download"][data-ftps-path="/read me.txt"]')
                        wait(download.is_file, 'download publishes the local file')
                        assert download.read_bytes() == b'fixture download\x00\xff'
                        wait(lambda: h['shown']('[data-action="ftps-upload"]:not(:disabled)'), 'FTPS is ready for upload')
                        click('[data-action="ftps-upload"]')
                        wait(lambda: h['shown']('[data-action="ftps-download"][data-ftps-path="/uploaded fixture.txt"]'),
                             'uploaded file appears in remote FTPS listing')
                        assert h['read']("""
                            const modal = document.querySelector('.modal:has(.ftps-browser)').getBoundingClientRect();
                            const toast = document.querySelector('.app-toast')?.getBoundingClientRect();
                            return toast && modal.bottom <= toast.top && toast.bottom <= innerHeight;
                        """), 'FTPS upload notification leaves all dialog controls reachable'
                    click('.ftps-browser .modal-actions [data-action="close-modal"]')
                    wait(lambda: not h['shown']('.ftps-browser'), 'FTPS Disconnect closes the browser')
                finally:
                    peer.terminate()
                    try:
                        peer.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        peer.kill()
                        peer.wait()
    finally:
        h['execute']('window.fetch = window.__ternwayFtpsFetch; delete window.__ternwayFtpsFetch;')
    h['check']('Native FTPS buttons connect and refresh over real TLS, transfer files, and disconnect')


def library(h):
    rect = h['request']('GET', f"/session/{h['session']}/window/rect")
    resize(h, 640, 480)
    set_text_size(h, '130')
    remote_desktop(h)
    ftps(h)
    snippets_and_monitor(h)
    set_text_size(h, '100')
    resize(h, rect['width'], rect['height'])


def snippets_and_monitor(h):
    click, wait, fill = h['click'], h['wait'], h['type_into']
    click('.server-rail [data-library-page="snippets"]')
    click('[data-action="snippet-new"]')
    form = '[data-form="snippet"]'
    snippet = '.snippet-item'
    name = 'Layout QA snippet'
    command = 'printf layout-qa'
    fill(f'{form} [name="name"]', name)
    fill(f'{form} [name="command"]', command)
    click(f'{form} [type="submit"]')
    wait(lambda: h['shown'](snippet) and h['shown']('[data-action="snippet-copy"]'), 'saved snippet appears with its actions')
    h['check_layout']('.content-area', 'populated-snippets')
    click('[data-action="snippet-copy"]')
    wait(lambda: h['invoke']('read_clipboard_text') == command, 'Copy command writes the native clipboard')
    click('[data-action="snippet-edit"]')
    fill(f'{form} [name="name"]', name + ' edited')
    click(f'{form} [type="submit"]')
    wait(lambda: h['read']('return document.querySelector(arguments[0])?.textContent.includes(arguments[1]);',
                          snippet, name + ' edited'), 'edited snippet is saved')
    click('[data-action="snippet-refresh"]')
    wait(lambda: h['shown'](snippet), 'refreshed snippets retain the saved entry')
    click('[data-action="snippet-delete"]')
    cancel_confirmation(h, name)
    assert h['shown'](snippet)
    click('[data-action="snippet-delete"]')
    click('.app-dialog [data-action="accept-app-dialog"]')
    wait(lambda: not h['shown'](snippet) and h['read']("return document.querySelector('[data-snippet-list]').textContent.includes('Save a command');"),
         'confirmed deletion removes the fixture snippet')

    click('.server-rail [data-library-page="monitor"]')
    for status in ('critical', 'warning', 'failed', 'watched', 'all'):
        selector = f'[data-monitor-filter="{status}"]'
        click(selector)
        assert h['shown'](selector + '[aria-pressed="true"]'), status
    auto = '[data-action="monitor-auto"]'
    click(auto)
    wait(lambda: h['read']("return document.querySelector('.app-toast')?.textContent.includes('Watch a host');"),
         'Auto-check explains why a watched host is required')
    assert h['shown'](auto + '[aria-pressed="false"]')
    click('.app-toast [data-action="dismiss-toast"]')
    click('.monitor-thresholds > summary')
    h['check_layout']('.content-area', 'monitor-threshold-controls')
    assert h['shown']('[data-form="monitor-thresholds"] button[type="submit"]')
    click('.monitor-thresholds > summary')
    click('.server-rail [data-library-page="hosts"]')
    h['check']('Live Snippets CRUD, native clipboard, and monitor buttons have observable effects')


def connected(h):
    rect = h['request']('GET', f"/session/{h['session']}/window/rect")
    resize(h, 850, 640)
    set_text_size(h, '130')
    tool_buttons(h)
    dock_buttons(h)
    dock_find_keeps_focus(h)
    populated_monitor(h)
    set_text_size(h, '100')
    resize(h, rect['width'], rect['height'])


def tool_buttons(h):
    click, wait, read, view = (h[key] for key in ('click', 'wait', 'read', 'select_server_view'))

    def assert_pinned_actions(selector):
        wait(lambda: h['shown'](selector), 'tool row actions appear')
        geometry = read("""
            return [...document.querySelectorAll(arguments[0])].map(button => {
                const table = button.closest('.table-scroll');
                const port = table.getBoundingClientRect();
                const rect = button.getBoundingClientRect();
                return {name: button.getAttribute('aria-label'), scrollLeft: table.scrollLeft,
                    hiddenWidth: table.scrollWidth - table.clientWidth,
                    fits: rect.left >= port.left && rect.right <= port.right};
            });
        """, selector)
        assert geometry and all(button['name'] and button['scrollLeft'] == 0
                                and button['hiddenWidth'] > 0 and button['fits'] for button in geometry), geometry

    h['execute']("""
        const trace = window.__ternwayActionTrace = {calls: [], original: window.fetch};
        window.fetch = (input, options) => {
            const url = new URL(typeof input === 'string' ? input : input.url);
            const command = decodeURIComponent(url.pathname.slice(1));
            if (url.protocol === 'ipc:' && ['signal_process', 'service_action', 'package_action',
                'firewall_action', 'run_quick_action'].includes(command)) trace.calls.push(command);
            return trace.original(input, options);
        };
    """)
    try:
        view('services')
        assert_pinned_actions('[data-service-row="fixture.service"] .row-action')
        click('[data-service-details="fixture.service"]')
        wait(lambda: read("return document.querySelector('.modal-service .service-properties')?.textContent.includes('Fixture service');"),
             'service details show real fixture data')
        h['check_layout']('.modal-service', 'populated-service-details')
        close_dialog(h)
        click('[data-service="fixture.service"][data-service-action="stop"]')
        cancel_confirmation(h, 'fixture.service')

        view('processes')
        assert_pinned_actions('[data-process-action][data-pid="42"]')
        for action in ('term', 'kill'):
            click(f'[data-process-action="{action}"][data-pid="42"]')
            cancel_confirmation(h, '42')

        view('packages')
        wait(lambda: h['shown']('[data-package-details]'), 'package rows appear')
        click('[data-package-action="upgrade-all"]')
        cancel_confirmation(h, 'pending upgrade')
        h['type_into']('[data-field="package-query"]', 'fixture')
        click('[data-action="search-packages"]')
        wait(lambda: h['shown']('[data-package-details="fixture"]'), 'package search returns the fixture result')
        click('[data-package-details="fixture"]')
        wait(lambda: read("return document.querySelector('.package-details-output')?.textContent.includes('Package: fixture');"),
             'package details contain fixture metadata')
        click('[data-action="copy-package-details"]')
        wait(lambda: 'Package: fixture' in h['invoke']('read_clipboard_text'), 'package Copy writes the native clipboard')
        close_dialog(h)

        view('administration')
        click('[data-firewall-action="disable"]')
        cancel_confirmation(h, 'firewall')
        click('[data-administration-tab="actions"]')
        click('[data-quick-action="reboot"]')
        cancel_confirmation(h, 'reboot')
        click('[data-administration-tab="firewall"]')
        assert not read('return window.__ternwayActionTrace.calls;'), 'cancelled remote actions must not reach native IPC'
    finally:
        h['execute']('window.fetch = window.__ternwayActionTrace.original; delete window.__ternwayActionTrace;')

    for page, action, form in (
        ('cron', 'new-cron', 'cron'), ('accounts', 'new-user', 'user'), ('tunnels', 'new-tunnel', 'tunnel'),
        ('commands', 'new-command', 'command'), ('docker', 'docker-create', 'docker'),
    ):
        view(page)
        click(f'[data-action="{action}"]')
        painted_layout(h, lambda: h['shown'](f'[data-form="{form}"]'), f'{form} opens from {page}')
        h['check_layout']('.backdrop .modal', f'{page}-action-form')
        close_dialog(h)

    view('logs')
    wait(lambda: read("""return document.querySelector('.logs-control-group [data-logs-source].active')
        ?.getAttribute('aria-pressed') === 'true';"""), 'the active Logs source is marked as pressed')
    click('[data-action="load-log-viewer"][data-log-scope="workspace"]')
    output = '[data-log-output="workspace"]'
    wait(lambda: read('return document.querySelector(arguments[0])?.textContent.includes("fixture service started");', output),
         'Load logs renders the fixture journal')
    click('[data-action="copy-log-viewer"][data-log-scope="workspace"]')
    wait(lambda: 'fixture service started' in h['invoke']('read_clipboard_text'), 'Copy logs writes the native clipboard')
    wait(lambda: read("""
        const toast = document.querySelector('.app-toast')?.getBoundingClientRect();
        const workspace = document.querySelector('.app-shell').getBoundingClientRect();
        return toast && toast.top >= workspace.bottom && toast.bottom <= innerHeight;
    """), 'the log notification leaves workspace buttons visible and clickable')
    click('[data-action="clear-log-viewer"][data-log-scope="workspace"]')
    wait(lambda: read('return document.querySelector(arguments[0])?.textContent === "Load a log source to begin.";', output),
         'Clear logs empties the viewer')
    h['check']('Live connected tool buttons open forms, load and copy fixture data, and cancel remote writes')


def dock_buttons(h):
    click, read = h['click'], h['read']
    h['select_server_view']('terminal')
    terminal = read("return document.querySelector('.term-tab.active').dataset.terminalTab;")
    click('.workspace-nav [data-action="dock-files"]')
    folder = '.local-files .file-name-button[data-path$="/folder-00"]'
    h['wait'](lambda: h['shown'](folder), 'local fixture appears in the dock')
    for position, orientation in (('bottom', 'horizontal'), ('right', 'vertical')):
        click('.workspace-nav [aria-label="Dock layout"]')
        click('.workspace-menu [data-action="dock-position"]')
        painted_layout(h, lambda: h['shown'](f'.dock-layout.dock-{position} [data-dock-divider][aria-orientation="{orientation}"]'),
                      f'dock moves {position}')
        assert read("return document.querySelector('.term-tab.active').dataset.terminalTab;") == terminal
        h['check_layout']('.dock-main', f'files-dock-{position}')
        h['check_layout']('.terminal-dock', f'terminal-dock-{position}')
        divider = '[data-dock-divider]'
        assert h['execute']("""
            const divider = document.querySelector(arguments[0]);
            divider.focus();
            return document.activeElement === divider;
        """, divider)
        value = lambda: int(read("return document.activeElement.getAttribute('aria-valuenow');"))
        start = value()
        keys = ('\ue015', '\ue013') if position == 'bottom' else ('\ue014', '\ue012')
        for key, expected in zip(keys, (start + 5, start), strict=True):
            h['request']('POST', f"/session/{h['session']}/actions", {'actions': [
                {'type': 'key', 'id': 'dock-resize', 'actions': [
                    {'type': phase, 'value': key} for phase in ('keyDown', 'keyUp')
                ]},
            ]})
            assert value() == expected
    click(folder)
    h['wait'](lambda: read("return document.querySelector('.local-files [data-local-file-rows]').textContent.includes('fixture.txt');"),
              'folder button loads its local contents')
    (h['root'] / 'local-files' / 'folder-00' / 'refresh-marker.txt').write_text('Refresh fixture\n')
    click('.local-files [data-action="refresh-local-files"]')
    h['wait'](lambda: read("return document.querySelector('.local-files [data-local-file-rows]').textContent.includes('refresh-marker.txt');"),
              'Refresh displays a newly created local file')
    click('.local-files [data-action="local-back"]')
    h['wait'](lambda: h['shown'](folder), 'Back restores the local fixture listing')
    click('.local-files [data-action="local-forward"]')
    h['wait'](lambda: read("return document.querySelector('.local-files .breadcrumbs [aria-current=location]')?.textContent === 'folder-00';"),
              'Forward returns to the fixture subfolder')
    click(f'.local-files .breadcrumbs [data-path="{h["root"] / "local-files"}"]')
    h['wait'](lambda: h['shown'](folder), 'the path breadcrumb restores the local fixture listing')
    click('.local-files [aria-label="Go to local folder"]')
    h['type_into']('[data-form="input-prompt"] [name="value"]', str(h['root'] / 'local-files' / 'folder-00'))
    click('[data-form="input-prompt"] button[type="submit"]')
    h['wait'](lambda: read("return document.querySelector('.local-files .breadcrumbs [aria-current=location]')?.textContent === 'folder-00';"),
              'the direct local path control opens a folder inside the dock')
    click('.local-files [data-action="local-back"]')
    h['wait'](lambda: h['shown'](folder), 'direct local path visits are recorded in history')
    click('.workspace-nav [data-view="files"]')
    painted_layout(h, lambda: h['shown']('[data-file-drop]') and not h['shown']('.dock-layout'), 'Files expands the file browser')
    h['select_server_view']('terminal')
    assert read("return document.querySelector('.term-tab.active').dataset.terminalTab;") == terminal
    h['check']('Dock controls reposition and resize both orientations by keyboard, expand Files and retain the terminal session')


def dock_find_keeps_focus(h):
    click, wait, read = (h[key] for key in ('click', 'wait', 'read'))
    h['select_server_view']('processes')
    click('[data-action="command-search"]')
    h['type_into']('.palette input', 'Terminals beside this view')
    click('.palette [role="option"]')
    wait(lambda: h['shown']('.terminal-dock') and h['shown']('.dock-main .table-scroll'), 'processes and docked terminal are ready')
    click('.terminal-dock [data-action="find-terminal"]')
    search = '.terminal-search:not([hidden]) input'
    h['type_into'](search, 'CI_REFRESH_FIND')
    h['execute']("""
        const input = document.querySelector(arguments[0]);
        input.focus();
        input.setSelectionRange(3, 5);
        window.__findProcessTable = document.querySelector('.dock-main .table-scroll');
    """, search)
    wait(lambda: read("""
        const table = document.querySelector('.dock-main .table-scroll');
        return table && table !== window.__findProcessTable;
    """), 'automatic Processes refresh redraws the dock workspace')
    assert read("""
        const input = document.querySelector(arguments[0]);
        return input === document.activeElement && input.value === 'CI_REFRESH_FIND' &&
            input.selectionStart === 3 && input.selectionEnd === 5;
    """, search), 'live refresh keeps input and caret in Find'
    click('[data-search="close"]')
    assert read("return document.activeElement.matches('.terminal-host:not([hidden]) .ghostty-input');")
    click('.workspace-nav [data-view="terminal"]')
    h['check']('background Processes refresh preserves docked terminal Find focus and caret')


def populated_monitor(h):
    host = h['resource_host']['id']
    click, wait = h['click'], h['wait']
    click('.server-rail [data-library-page="monitor"]')
    watch = f'[data-action="monitor-watch"][data-monitor-host="{host}"]'
    click(watch)
    assert h['shown'](watch + '[aria-pressed="true"]')
    auto = '[data-action="monitor-auto"]'
    click(auto)
    wait(lambda: h['shown'](auto + '[aria-pressed="true"]'), 'watching a fixture host enables auto-check')
    click(auto)
    assert h['shown'](auto + '[aria-pressed="false"]')
    click(f'[data-action="monitor-detail"][data-monitor-host="{host}"]')
    wait(lambda: h['shown']('.monitor-detail [data-action="monitor-check"]'), 'fixture monitor details are visible')
    h['check_layout']('.content-area', 'populated-monitor')
    click('.monitor-detail [data-action="monitor-close"]')
    click(watch)
    assert h['shown'](watch + '[aria-pressed="false"]')
    workspace = '.workspace-tab:not(.workspace-tab-local)[data-workspace-tab]'
    assert h['execute']("""
        const tab = document.querySelector(arguments[0]);
        tab.scrollIntoView({block:'nearest', inline:'nearest'});
        const close = tab.querySelector('.workspace-tab-close');
        return [tab, close].every(control => {
            const rect = control.getBoundingClientRect();
            return control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        });
    """, workspace), 'the workspace tab and Close remain clickable from Monitor at 130% text'
    click(workspace)
    h['select_server_view']('terminal')
    h['check']('Monitor Watch, Auto-check and detail buttons operate on the loopback SSH host')
