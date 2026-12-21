#!/usr/bin/env python3
"""Isolated Linux WebKitGTK end-to-end checks; no browser simulation or live accounts."""
import base64
import http.client
import json
import os
from pathlib import Path
import select
import socket
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from native_webdriver import request as webdriver_request
import native_directory_review
import native_page_layout_review
import native_action_review
import native_workspace_actions_review

if not sys.platform.startswith("linux"):
    raise SystemExit("Run this harness on an isolated Linux test runner.")
binary = Path(sys.argv[1]).resolve(strict=True)
root = Path(os.environ["TERNWAY_GUI_ROOT"]).resolve()
root.mkdir(mode=0o700, parents=True, exist_ok=False)
artifacts = root / "artifacts"
artifacts.mkdir()
native_directory_review.prepare(root)
for name in ["config", "data", "cache", "shell"]:
    (root / name).mkdir(mode=0o700)
os.environ.update({"XDG_CONFIG_HOME": str(root / "config"), "XDG_DATA_HOME": str(root / "data"), "XDG_CACHE_HOME": str(root / "cache"), "SHELL": "/bin/sh", "ENV": "/dev/null", "BASH_ENV": "/dev/null", "ZDOTDIR": str(root / "shell"), "TAURI_WEBVIEW_AUTOMATION": "true"})
os.environ['TERNWAY_QA_KNOWN_HOSTS'] = str(root / 'known_hosts')
config = root / "config" / "ternway"
config.mkdir()
(config / "config").write_text("command = /bin/sh\nenv = PS1=CI_TEST_PROMPT\nshell-integration = none\nwindow-save-state = always\nsave-scrollback = true\nclipboard-history = false\nquick-terminal-autohide = false\n")
log = (artifacts / "driver.log").open("w")
reserved = socket.socket()
reserved.bind(('127.0.0.1', 0))
driver_port = reserved.getsockname()[1]
reserved.close()
# This Linux-only suite uses WebKit's native binary capability directly. Avoid
# an intermediary HTTP pool whose stale upstream connection can lose input.
driver = subprocess.Popen(["/usr/bin/WebKitWebDriver", f"--port={driver_port}", "--host=127.0.0.1"], stdout=log, stderr=log, start_new_session=True)
base = f"http://127.0.0.1:{driver_port}"
verified_app = False
session = None
fixture = None
fixture_log = None
checks = []
layout_checks = []
activations = {'pointer': 0, 'keyboard': 0}

def request(method, path, body=None, *, idempotent=False):
    if driver.poll() is not None: raise RuntimeError("Owned test driver exited; refusing to contact another process")
    return webdriver_request(base,method,path,body,idempotent=idempotent,alive=lambda:driver.poll() is None)

def wait(test, description, timeout=30):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        try:
            result = test()
            if result:
                return result
        except (RuntimeError, urllib.error.URLError, http.client.RemoteDisconnected) as error:
            # WebKit can reset a polling connection while restored webviews attach.
            # Keep the same bounded assertion; a persistent disconnect still fails.
            last = error
        time.sleep(0.15)
    raise AssertionError(f"Timed out: {description}: {last}")

def execute(script, *args, idempotent=False):
    return request("POST", f"/session/{session}/execute/sync", {"script": script, "args": list(args)},idempotent=idempotent)

def read(script, *args):
    """Only call with read-only DOM queries; never input, clicks, or IPC writes."""
    return execute(script,*args,idempotent=True)

def invoke(command, **args):
    read_only = command in {'get_state','list_workspaces','list_transfer_jobs','terminal_activities','read_clipboard_text','preview_library_backup','read_remote_file','list_remote_files','plugin:window|is_decorated','plugin:window|is_resizable','plugin:app|identifier'}
    result = request("POST", f"/session/{session}/execute/async", {"script": "const done=arguments[arguments.length-1]; window.__TAURI_INTERNALS__.invoke(arguments[0],arguments[1]).then(value=>done({ok:true,value}),error=>done({ok:false,error}));", "args": [command, args]},idempotent=read_only)
    if not result["ok"]:
        raise RuntimeError(str(result["error"]))
    return result.get("value")

def element(selector):
    # Expanded and compact rails expose the same actions. Resolve the visible
    # control rather than whichever hidden variant occurs first in DOM order.
    result = read("return [...document.querySelectorAll(arguments[0])].find(el=>!!el.getClientRects().length) ?? null;", selector)
    if result is None:
        raise RuntimeError(f'No visible element: {selector}')
    return result["element-6066-11e4-a52e-4f735466cecf"]

def click(selector):
    deadline = time.monotonic() + 30
    def prepare():
        target = element(selector)
        present = execute("arguments[0].scrollIntoView({block:'center'});return true;", {"element-6066-11e4-a52e-4f735466cecf": target}, idempotent=True)
        return target if present else None
    while time.monotonic() < deadline:
        # Lookup/scroll are safe to retry if WebKit resets its connection during
        # a render. Do not replay a click whose delivery is uncertain.
        target = wait(prepare, selector, timeout=max(0, deadline-time.monotonic()))
        try:
            request("POST", f"/session/{session}/element/{target}/click", {})
            activations['pointer'] += 1
            return
        except RuntimeError as error:
            # Queue-completion events can replace a button between lookup and
            # click. A stale reference means the driver never clicked it.
            if 'stale element reference' not in str(error):
                raise
    raise AssertionError(f'Continuously replaced click target: {selector}')

def right_click(selector):
    def pointer(actions):
        request('POST', f'/session/{session}/actions', {'actions': [
            {'type': 'pointer', 'id': 'host-context-click', 'parameters': {'pointerType': 'mouse'}, 'actions': actions},
        ]})

    def move_to_target():
        target = execute("""
            const element = [...document.querySelectorAll(arguments[0])].find(el => el.getClientRects().length);
            element?.scrollIntoView({block: 'center'});
            return element ?? null;
        """, selector, idempotent=True)
        if not target:
            return False
        pointer([{'type': 'pointerMove', 'duration': 0, 'origin': target, 'x': 0, 'y': 0}])
        return shown(f'{selector}:hover')

    # A Hosts refresh can replace the card while moving the pointer. Only retry
    # the move; send the secondary press and release exactly once.
    wait(move_to_target, f'hover {selector} before right click')
    pointer([{'type': 'pointerDown', 'button': 2}, {'type': 'pointerUp', 'button': 2}])
    request('DELETE', f'/session/{session}/actions')
    activations['pointer'] += 1

def review_host_right_clicks():
    # WebKitWebDriver can deliver secondary pointerUp as a primary mouseup,
    # leaving the secondary button pressed. Run these checks after all drags.
    row = '.server-item.active'
    wait(lambda: shown(row), 'the restored host is visible in the sidebar')
    right_click(row)
    wait(lambda: shown('.workspace-menu [data-server-action="edit"]'), 'right click opens the sidebar host menu')
    native_workspace_actions_review.press_key(globals(), '\ue00c')
    assert read("return document.activeElement?.matches('.server-item.active');")
    click('[data-action="workspace-home"]')
    wait(lambda: shown('.host-card'), 'saved host cards on the Hosts page')
    menu_positions = []
    for card in ['.host-card-cell:first-child .host-card', '.host-card-cell:last-child .host-card']:
        right_click(card)
        wait(lambda: shown('.hosts-inspector[data-positioned]'), 'right click opens the host card actions')
        check_layout('.hosts-inspector', 'host-actions')
        geometry = read("""
          const card = document.querySelector('.host-card-actions[aria-expanded=true]').previousElementSibling.getBoundingClientRect();
          const actions = document.querySelector('.hosts-inspector').getBoundingClientRect();
          return {left: actions.left, adjacent: Math.abs(actions.top-card.bottom) <= 8 || Math.abs(card.top-actions.bottom) <= 8,
            overlapsCard: actions.left < card.right && actions.right > card.left, fits: actions.right <= innerWidth};
        """)
        assert geometry['adjacent'] and geometry['overlapsCard'] and geometry['fits'], geometry
        menu_positions.append(geometry['left'])
        click('[data-action="close-library-host"]')
        assert read("return document.activeElement?.classList.contains('host-card');")
    assert menu_positions[1] > menu_positions[0] + 30, menu_positions
    check('right click opens actions for sidebar hosts and anchors each Hosts menu beside its card')

def type_into(selector, text):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        target = wait(lambda: element(selector), f'input ready: {selector}',
                      timeout=max(0, deadline - time.monotonic()))
        try:
            request("POST", f"/session/{session}/element/{target}/clear", {})
            # WebKit rejects an empty send-keys payload; clear already performed that edit.
            if text:
                request("POST", f"/session/{session}/element/{target}/value", {"text": text, "value": list(text)})
            return
        except RuntimeError as error:
            # Settings can replace the field after lookup. A stale element reply
            # confirms that WebDriver did not send input to that element.
            if 'stale element reference' not in str(error):
                raise
    raise AssertionError(f'Continuously replaced input: {selector}')


def shown(selector):
    return read("return [...document.querySelectorAll(arguments[0])].some(el=>!!el.getClientRects().length);", selector)

def open_local():
    if not shown('[data-action="open-local"]'):
        click('[aria-label="Open workspace"]')
    click('[data-action="open-local"]')

def select_server_view(view):
    if not shown(f'.workspace-nav [data-view="{view}"]'):
        click('[aria-label="Server tools"]')
    click(f'[data-view="{view}"]')

def switch_theme():
    click('[data-action="command-search"]')
    type_into('.palette input', 'Switch to')
    click('.palette [role="option"]')

def compact_terminal_geometry():
    result = read("""
      const surface=document.querySelector('[data-terminal-surface]'), content=document.querySelector('.content-area');
      const frame=content.getBoundingClientRect(), terminal=surface.getBoundingClientRect();
      const controls=Array.from(content.querySelectorAll('[data-action="new-terminal"], [data-action="clear-terminal"], [data-action="reconnect-terminal"]'));
      return {gap:terminal.top-frame.top, bottom:frame.bottom-terminal.bottom,
        height:terminal.height, available:frame.height, scroll:content.scrollHeight-content.clientHeight,
        heading:!!content.querySelector('.page-head'),
        controlsFit:controls.length>=2 && controls.every(el=>{const r=el.getBoundingClientRect();return r.width>0 && r.left>=frame.left && r.right<=frame.right && r.top>=frame.top && r.bottom<=terminal.top;})};
    """)
    assert 0 <= result['gap'] <= 72 and 0 <= result['bottom'] <= 28, result
    assert result['height'] >= result['available'] - 98 and result['scroll'] <= 1, result
    assert not result['heading'] and result['controlsFit'], result
    return result

def start():
    global session, verified_app
    verified_app = False
    # WebKit may still be releasing the previous automation session after exit.
    # Observe native-driver readiness before the one-shot session POST.
    wait(lambda: request("GET", "/status").get("ready"), "native driver ready for a new session")
    response = request("POST", "/session", {"capabilities": {"alwaysMatch": {"webkitgtk:browserOptions": {"binary": str(binary)}}}})
    session = response["sessionId"]
    request("POST", f"/session/{session}/timeouts", {"script": 30000, "pageLoad": 30000, "implicit": 0})
    wait(lambda: shown('[data-action="credential-settings"]'), "app bootstrap")
    verified_app = True
    assert invoke('plugin:window|is_decorated', label='main')
    assert invoke('plugin:window|is_resizable', label='main')
    chrome = read("""
      const shell=document.querySelector('.app-shell').getBoundingClientRect();
      return {platform:document.querySelector('#app').dataset.platform,
        extraChrome:!!document.querySelector('.titlebar,.window-controls,.rail-brand'),
        top:shell.top,bottom:shell.bottom,height:window.innerHeight};
    """)
    assert chrome['platform'] == 'linux' and not chrome['extraChrome'], chrome
    assert abs(chrome['top']) <= 1 and abs(chrome['bottom'] - chrome['height']) <= 1, chrome
    check('Linux has one native titlebar and the workspace fills the client area')

def screenshot(name):
    value = request("GET", f"/session/{session}/screenshot")
    (artifacts / name).write_bytes(base64.b64decode(value))

def check(name):
    checks.append(name)
    print(f"PASS {name}", flush=True)


def check_layout(selector, surface):
    native_page_layout_review.assert_layout(globals(), selector, surface)

trap = socket.socket()
trap.bind(("127.0.0.1", 0))
trap.listen()
port = trap.getsockname()[1]
ssh_config = root / "ssh-config"
ssh_config.write_text(f"Host ci-loopback\n HostName 127.0.0.1\n User qa\n Port {port}\nHost github.com\n HostName github.com\n User git\n")
sidebar_restart_config = None
try:
    wait(lambda: request("GET", "/status") is not None, "driver startup")
    ghostty_config = config.parent / "ghostty" / "config"
    ghostty_config.parent.mkdir()
    ghostty_config.write_text("window-width = 80\nwindow-height = 20\nfullscreen = true\nwindow-decoration = false\n")
    app_config = config / "config"
    app_config.write_text("config-file = ?../ghostty/config\n" + app_config.read_text())
    start()
    native_action_review.prepare_local_files(globals())
    def check_startup_size():
        size = wait(lambda: read("return {width:window.innerWidth,height:window.innerHeight};"), "startup window geometry")
        assert 1100 <= size['width'] <= 1440 and 700 <= size['height'] <= 900, size
    wait(lambda: shown('.workspace-home'), 'fresh window opens to Hosts')
    native_workspace_actions_review.review_library(globals())
    native_page_layout_review.review_library(globals())
    native_action_review.library(globals())
    click('.workspace-home [data-action=open-local]')
    wait(lambda: element('.ghostty-input'), 'initial local shell')
    check_layout('.content-area-local', 'local-terminal')
    pane = read("return document.querySelector('.term-tab.active').dataset.terminalTab;")
    click('[data-action=workspace-home]')
    wait(lambda: shown('.workspace-home'), 'workspace home')
    assert read("return document.querySelector('.workspace-tab-local').getAttribute('tabindex')==='0';")
    click('.workspace-home [data-action=open-local]')
    wait(lambda: read("return document.querySelector('.term-tab.active')?.dataset.terminalTab===arguments[0];", pane), 'return to the same local pane')
    check('workspace home opens and resumes an existing terminal without replacing it')
    check_startup_size()
    native_page_layout_review.review_quick_terminal(globals())
    assert not invoke('plugin:window|is_fullscreen', label='main')
    assert all(entry['key'] not in ('window-width', 'window-height', 'fullscreen', 'window-decoration') for entry in invoke('load_config')['entries'])
    check('fresh workspace uses normal window size and decorations with a shared Ghostty config')
    click('.term-tab-close')
    wait(lambda: shown('.terminal-empty') or shown('[data-app-dialog]'), 'close final local terminal')
    if shown('[data-app-dialog]'):
        click('[data-action="accept-app-dialog"]')
    wait(lambda: shown('.terminal-empty'), 'last local shell stays closed')
    assert read("return document.querySelectorAll('.terminal-host').length;") == 0
    click('[data-workspace-close="local"]')
    wait(lambda: not shown('.workspace-tab-local'), 'local workspace closes')
    open_local()
    wait(lambda: element('.ghostty-input'), 'explicitly reopen local workspace')
    assert read("return document.querySelectorAll('.term-tab').length;") == 1
    check('last local terminal and Local workspace close without replacement shells and reopen explicitly')
    textarea = wait(lambda: element('.ghostty-input'), "local terminal")
    # The marker is encoded in the command so shell echo cannot satisfy this assertion.
    expected = "CI_NATIVE_λ_漢字"
    escaped = ''.join('\\%03o' % byte for byte in expected.encode())
    request("POST", f"/session/{session}/element/{textarea}/value", {"text": f"printf '{escaped}\\n'\n"})
    wait(lambda: read("return document.querySelector('.terminal-layer')?.textContent?.includes(arguments[0]) || Array.from(document.querySelectorAll('.ghostty-accessibility')).some(el=>el.textContent.includes(arguments[0]));", expected), "real PTY Unicode output")
    assert read("return !!document.querySelector('.ghostty-terminal[data-engine=libghostty-vt-native] canvas') && !document.querySelector('.xterm');")
    check("native WebKitGTK terminal accepts input and renders UTF-8 process output")
    request('POST', f'/session/{session}/actions', {'actions':[{'type':'key','id':'search-keys','actions':[
        {'type':'keyDown','value':'\ue009'}, {'type':'keyDown','value':'\ue008'},
        {'type':'keyDown','value':'f'}, {'type':'keyUp','value':'f'},
        {'type':'keyUp','value':'\ue008'}, {'type':'keyUp','value':'\ue009'}]}]})
    search_input = wait(lambda: element('.terminal-search:not([hidden]) input'), 'native scrollback search')
    request('POST', f'/session/{session}/element/{search_input}/value', {'text': expected})
    wait(lambda: read("return document.querySelector('.terminal-search-count')?.textContent==='1/1';"), 'Unicode match in native scrollback')
    screenshot('native-ghostty-search.png')
    click('[data-search="regex"]')
    type_into('.terminal-search:not([hidden]) input', '[')
    wait(lambda:read("return document.querySelector('.terminal-search-count')?.textContent.startsWith('Search:');"),'invalid regex reported without waiting for terminal output')
    screenshot('native-ghostty-invalid-search.png')
    type_into('.terminal-search:not([hidden]) input', expected)
    wait(lambda:read("return document.querySelector('.terminal-search-count')?.textContent==='1/1';"),'search recovers from invalid regex')
    click('[data-search="regex"]')
    click('[data-search="close"]')
    check('native scrollback search finds real Unicode PTY output and highlights its cells')
    textarea = wait(lambda: element('.ghostty-input'), 'terminal after search')
    request('POST', f'/session/{session}/element/{textarea}/value', {'text': 'sleep 30\n'})
    prompt_count=read("return (document.querySelector('.terminal-layer')?.textContent.match(/CI_TEST_PROMPT/g)||[]).length;")
    request('POST', f'/session/{session}/actions', {'actions':[{'type':'key','id':'interrupt-keys','actions':[
        {'type':'keyDown','value':'\ue009'}, {'type':'keyDown','value':'c'},
        {'type':'keyUp','value':'c'}, {'type':'keyUp','value':'\ue009'}]}]})
    wait(lambda:read("return (document.querySelector('.terminal-layer')?.textContent.match(/CI_TEST_PROMPT/g)||[]).length>arguments[0];",prompt_count),'shell prompt after interrupt')
    interrupted = 'CI_NATIVE_INTERRUPT'
    interrupt_escaped = ''.join('\\%03o' % byte for byte in interrupted.encode())
    request('POST', f'/session/{session}/element/{textarea}/value', {'text': f"printf '{interrupt_escaped}\\n'\n"})
    wait(lambda: read("return Array.from(document.querySelectorAll('.ghostty-accessibility')).some(el=>el.textContent.includes(arguments[0]));", interrupted), 'native Ctrl+C interrupts the running process', timeout=12)
    check('Control reaches the native keyboard encoder and interrupts a real shell process')
    import native_terminal_review
    native_terminal_review.run(globals())
    import native_terminal_settings_review
    native_terminal_settings_review.run(globals())
    for width, height in [(1000, 700), (1280, 850), (1080, 720), (1400, 900)]:
        request("POST", f"/session/{session}/window/rect", {"width": width, "height": height})
        # Native decorations make the compositor's resize asynchronous. Wait
        # for the webview before measuring targets for the following tab drag.
        wait(lambda: read('return Math.abs(window.innerWidth-arguments[0])<=16;', width), 'resized local terminal viewport')
    check("window resizing keeps the terminal alive")

    click('[data-action="new-terminal"]')
    # A tab is rendered before its shell starts, then rendered again when the
    # startup IPC completes. Starting a drag between those renders loses capture.
    tab_ids = wait(lambda: read("const tabs=Array.from(document.querySelectorAll('.term-tab')); const output=document.querySelector('.terminal-host:not([hidden]) .ghostty-accessibility'); return tabs.length===2 && output?.textContent.includes('CI_TEST_PROMPT') && tabs.map(el=>el.dataset.tabGroup);"), 'second local shell prompt')
    request('POST', f'/session/{session}/execute/async', {'script': 'const done=arguments[arguments.length-1]; requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)));', 'args': []}, idempotent=True)
    drag_points = read("""
      const tab=document.querySelector('.term-tab').getBoundingClientRect();
      const surface=document.querySelector('[data-terminal-surface]').getBoundingClientRect();
      return {x:Math.round(tab.left+30), y:Math.round(tab.top+tab.height/2),
        endX:Math.round(surface.right-30), endY:Math.round(surface.top+60)};
    """)
    # The terminal overlay is outside the app root. Pointer capture must retain
    # the release when a tab is dragged over it, just as outside the window.
    request('POST', f'/session/{session}/actions', {'actions':[{'type':'pointer', 'id':'tab-drag', 'parameters':{'pointerType':'mouse'}, 'actions':[
        {'type':'pointerMove', 'duration':0, 'origin':'viewport', 'x':drag_points['x'], 'y':drag_points['y']},
        {'type':'pointerDown', 'button':0},
        {'type':'pointerMove', 'duration':250, 'origin':'viewport', 'x':drag_points['endX'], 'y':drag_points['endY']},
        {'type':'pointerUp', 'button':0},
    ]}]})
    wait(lambda: read("return Array.from(document.querySelectorAll('.term-tab')).map(el=>el.dataset.tabGroup).join(',')===arguments[0];", ','.join(reversed(tab_ids))), 'terminal drag completes over the terminal overlay')
    request('DELETE', f'/session/{session}/actions')
    click(f'.term-tab[data-tab-group="{tab_ids[0]}"]')
    wait(lambda: read("return document.querySelector('.term-tab.active')?.dataset.tabGroup===arguments[0] && !document.querySelector('.term-tab.dragging,.term-tab.drop-before,.term-tab.drop-after');", tab_ids[0]), 'next tab click remains responsive')
    check('terminal tabs finish drag over the terminal overlay and accept the next ordinary click')

    execute("""const input=document.querySelector('.terminal-host:not([hidden]) .ghostty-input');
      const data=new DataTransfer();data.setData('text/plain',arguments[0]);
      input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));""",
      r"printf '\033[2J\033[H\033[48;2;41;218;123m    \033[0mCI_IDLE_TAB\n'")
    request('POST', f'/session/{session}/actions', {'actions':[{'type':'key','id':'terminal-paint-marker','actions':[
        {'type':'keyDown','value':'\ue007'}, {'type':'keyUp','value':'\ue007'}]}]})
    def idle_tab_painted():
        return read("""
            const host = document.querySelector('.terminal-host:not([hidden])');
            if (!host?.querySelector('.ghostty-accessibility').textContent.includes('CI_IDLE_TAB')) return false;
            const pixel = host.querySelector('canvas').getContext('2d').getImageData(2, 2, 1, 1).data;
            return pixel[0] === 41 && pixel[1] === 218 && pixel[2] === 123 && pixel[3] === 255;
        """)
    wait(idle_tab_painted, 'first terminal tab paints its idle output')
    click(f'.term-tab[data-tab-group="{tab_ids[1]}"]')
    # Simulate a discarded backing store without changing the canvas dimensions or the native frame.
    execute("const canvas=document.querySelector('.terminal-host[hidden] canvas');canvas.width=canvas.width;")
    click(f'.term-tab[data-tab-group="{tab_ids[0]}"]')
    wait(idle_tab_painted, 'returning to the idle tab restores the canvas before any input', timeout=5)
    check('switching back to an idle terminal repaints its output without keyboard input')

    click('[data-action="split-terminal-right"]')
    wait(lambda: read("""
        const panes = [...document.querySelectorAll('.terminal-host:not([hidden])')];
        return panes.length === 2 && panes[1].classList.contains('focused-split')
            && getComputedStyle(panes[1]).outlineWidth === '1px';
    """), 'new split has the focus border')
    click('.terminal-pane-heading:not(.active)')
    assert read("""
        const panes = [...document.querySelectorAll('.terminal-host:not([hidden])')];
        return panes[0].classList.contains('focused-split') && panes[0].contains(document.activeElement)
            && !panes[1].classList.contains('focused-split');
    """), 'the focus border follows keyboard input'
    execute("""const input=document.querySelector('.terminal-host.focused-split .ghostty-input');
      const data=new DataTransfer();data.setData('text/plain',arguments[0]);
      input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));""",
      r"printf '\033]7;file://localhost/tmp/CI_PALETTE_PANE\007'")
    request('POST', f'/session/{session}/actions', {'actions':[{'type':'key','id':'palette-split-directory','actions':[
        {'type':'keyDown','value':'\ue007'}, {'type':'keyUp','value':'\ue007'}]}]})
    wait(lambda: read("return document.querySelector('.terminal-pane-heading.active')?.textContent.includes('CI_PALETTE_PANE');"),
         'first pane reports its directory')
    click('.terminal-pane-heading:not(.active)')
    click('[data-action="command-search"]')
    type_into('.palette input', 'CI_PALETTE_PANE')
    wait(lambda: read("return [...document.querySelectorAll('.palette [role=option]')].filter(el=>el.textContent.includes('CI_PALETTE_PANE')).length === 1;"),
         'command palette finds one pane by its working directory')
    click('.palette [role="option"]')
    assert read("""const panes=[...document.querySelectorAll('.terminal-host:not([hidden])')];
        return panes.length===2 && panes[0].classList.contains('focused-split') && panes[0].contains(document.activeElement);""")
    click('[data-action="command-search"]')
    type_into('.palette input', 'ssh qa@127.0.0.1:2222')
    assert read("return document.querySelector('.palette [role=option] .palette-title').textContent === 'Connect to qa@127.0.0.1:2222';")
    execute("document.querySelector('.palette input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));")
    assert not shown('.palette input')
    check('the command palette finds and focuses a split pane by directory and offers a direct SSH connection')
    click('.terminal-pane-heading:not(.active)')
    click('[aria-label="Terminal actions"]')
    click('[data-action="close-terminal-pane"]')
    wait(lambda: shown('[data-app-dialog]') or read("return document.querySelectorAll('.terminal-host:not([hidden])').length === 1;"),
         'close request either completes or asks about the split')
    if shown('[data-app-dialog]'):
        click('[data-action="accept-app-dialog"]')
    wait(lambda: read("return document.querySelectorAll('.terminal-host:not([hidden])').length === 1 && !document.querySelector('.terminal-host:not([hidden]).focused-split');"), 'closing the split restores the original pane')
    check('the split focus border follows the active input pane')

    execute("""const input=document.querySelector('.terminal-host:not([hidden]) .ghostty-input');
      input.focus();const data=new DataTransfer();data.setData('text/plain',arguments[0]);
      input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));""",
      r"sleep 1; printf '\033]2;CI_LIVE_TITLE\007\033]7;file://localhost/tmp\007'")
    request('POST', f'/session/{session}/actions', {'actions':[{'type':'key','id':'terminal-metadata','actions':[
        {'type':'keyDown','value':'\ue007'}, {'type':'keyUp','value':'\ue007'}]}]})
    click('[aria-label="Terminal actions"]')
    wait(lambda: read("return document.querySelector('.term-tab.active .term-tab-title')?.textContent==='CI_LIVE_TITLE';"), 'live shell title')
    assert read("return !!document.activeElement.closest('.workspace-menu') && document.querySelector('.term-tab.active .term-tab-close').getAttribute('aria-label')==='Close CI_LIVE_TITLE';")
    execute("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));")
    assert read("return document.activeElement.getAttribute('aria-label')==='Terminal actions';")
    check('live shell title and directory reports preserve the open terminal menu and its focus')

    execute("window.__settingsWorkspace=document.querySelector('.main-area');")
    click('[data-action="credential-settings"]')
    sections = read("return Array.from(document.querySelectorAll('.settings-nav button')).map(el=>el.textContent.trim());")
    assert sections == ['Appearance', 'Terminal', 'Connections', 'Security', 'Updates', 'About'], sections
    assert read("return document.querySelectorAll('.settings-group').length===1 && !!document.querySelector('#settings-appearance') && !document.querySelector('#settings-terminal');")
    click('[data-settings-page="terminal"]')
    assert read("return !!document.querySelector('#settings-terminal [data-form=config-settings]') && !document.querySelector('#settings-appearance');")
    assert read("return window.__settingsWorkspace===document.querySelector('.main-area');"), 'Settings open and page changes retain the main workspace'
    click('[data-settings-page="security"]')
    assert read("return !!document.querySelector('[data-action=lock-vault]') && !document.querySelector('#settings-terminal');")
    click('[data-settings-page="about"]')
    wait(lambda: read("return !!document.querySelector('.settings-content .about-details') && !document.querySelector('#settings-security');"), 'About settings page')
    assert read("return document.querySelector('.about-details')?.textContent.includes('libghostty-vt 1.0.1 (native)');")
    request('POST', f'/session/{session}/window/rect', {'width':640, 'height':480})
    wait(lambda: read("return window.innerHeight < 500;"), 'short About viewport')
    assert execute("""
        const tip = document.querySelector('.modal-settings .modal-head [data-project-link="support"]');
        const details = document.querySelector('.settings-content');
        if (!tip || !details) return false;
        const before = tip.getBoundingClientRect();
        details.scrollTop = details.scrollHeight;
        const after = tip.getBoundingClientRect();
        return details.scrollTop > 0 && before.top === after.top && after.top >= 0
          && after.bottom <= window.innerHeight
          && document.elementFromPoint(after.left + after.width / 2, after.top + after.height / 2) === tip;
    """)
    click('[data-settings-page="appearance"]')
    assert read("const modal=document.querySelector('.modal-settings'), nav=document.querySelector('.settings-nav'), footer=document.querySelector('.settings-footer');return modal.scrollHeight<=modal.clientHeight+1 && nav.getBoundingClientRect().top>=0 && footer.getBoundingClientRect().bottom<=window.innerHeight;")
    assert read("const items=[...document.querySelectorAll('.settings-nav-item')]; return items.every((item,i)=>i===0||item.getBoundingClientRect().top>=items[i-1].getBoundingClientRect().bottom);"), 'compact Settings navigation keeps each destination on a separate row'
    screenshot('settings-pages-narrow.png')
    request('POST', f'/session/{session}/window/rect', {'width':1400, 'height':900})
    screenshot('settings-pages.png')
    import native_ui_review
    native_ui_review.run(globals())

    # Geometry and zoom checks can reflow earlier output outside the viewport.
    # Produce this test's output afterward so each theme must preserve visible
    # real PTY content without relying on another fixture's scroll position.
    click('.modal-settings [data-action="close-modal"]')
    terminal_theme_marker = 'CI_THEME_RETENTION'
    theme_escaped = ''.join('\\%03o' % byte for byte in terminal_theme_marker.encode())
    theme_command = f"printf '{theme_escaped}\\n'"
    execute("const el=document.querySelector('.terminal-host:not([hidden]) .ghostty-input');const data=new DataTransfer();data.setData('text/plain',arguments[0]);el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));", theme_command)
    request('POST', f'/session/{session}/actions', {'actions': [{'type': 'key', 'id': 'theme-fixture-enter', 'actions': [
        {'type': 'keyDown', 'value': '\ue007'}, {'type': 'keyUp', 'value': '\ue007'}]}]})
    wait(lambda: read("return [...document.querySelectorAll('.terminal-host:not([hidden]) .ghostty-accessibility')].some(el=>el.textContent.includes(arguments[0]));", terminal_theme_marker), 'fresh native output before theme changes')
    screenshot('theme-retention-before.png')
    click('[data-action="credential-settings"]')
    click('[data-settings-page="appearance"]')

    assert sections[-1] == "About", sections
    assert read("return document.querySelector('#app').dataset.colorTheme;") == 'ternway-dark'
    theme_ids = ['ternway-dark', 'ternway-light', 'github-light', 'github-dark', 'github-dark-dimmed',
                 'github-light-high-contrast', 'github-dark-high-contrast', 'github-light-colorblind',
                 'github-dark-colorblind', 'dracula']
    def terminal_matches_app(theme_id):
        return read("""
          const style = getComputedStyle(document.documentElement);
          const color = key => style.getPropertyValue(key).trim();
          return document.querySelector('#app').dataset.colorTheme === arguments[0]
            && color('--terminal-background') === color('--canvas')
            && color('--terminal-foreground') === color('--ink');
        """, theme_id)
    def saved_theme_is(theme_id):
        values = [line.partition('=')[2].strip().strip('"') for line in (config / 'config').read_text().splitlines()
                  if line.partition('=')[0].strip() == 'app-theme']
        return bool(values) and values[-1] == theme_id
    def wait_saved_theme(theme_id):
        wait(lambda: saved_theme_is(theme_id), f'{theme_id} workspace preference saved to config')
    def primary_button_metrics():
        return read("""
          const button=document.querySelector('.settings-footer .button-primary'),style=getComputedStyle(button),rect=button.getBoundingClientRect();
          const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const context=canvas.getContext('2d');
          const rgb=color=>{context.clearRect(0,0,1,1);context.fillStyle=color;context.fillRect(0,0,1,1);return [...context.getImageData(0,0,1,1).data].slice(0,3);};
          const luminance=values=>values.map(value=>{value/=255;return value<=.04045?value/12.92:((value+.055)/1.055)**2.4;}).reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index],0);
          const foreground=luminance(rgb(style.color)),background=luminance(rgb(style.backgroundColor));
          return {contrast:(Math.max(foreground,background)+.05)/(Math.min(foreground,background)+.05),background:rgb(style.backgroundColor).join(','),accent:rgb(getComputedStyle(document.documentElement).getPropertyValue('--accent')).join(','),x:rect.left+rect.width/2,y:rect.top+rect.height/2,height:rect.height,top:rect.top,shadow:style.boxShadow,transform:style.transform};
        """)
    def hover_point(x,y):
        request('POST', f'/session/{session}/actions', {'actions':[{'type':'pointer','id':'button-hover','parameters':{'pointerType':'mouse'},'actions':[{'type':'pointerMove','duration':0,'origin':'viewport','x':int(x),'y':int(y)}]}]})
    for theme_id in theme_ids:
        native_ui_review.select_theme(globals(), theme_id)
        wait(lambda: terminal_matches_app(theme_id), f'live {theme_id} terminal matches app background and text')
        assert read("return document.querySelector('.terminal-layer').textContent.includes(arguments[0]);", terminal_theme_marker), 'Theme changes preserve terminal output'
        hover_point(5,5)
        normal=wait(lambda: (value if (value:=primary_button_metrics())['background']==value['accent'] else None), 'normal button palette')
        assert normal['contrast']>=4.5 and abs(normal['height']-34)<0.1 and normal['shadow']=='none', (theme_id,normal)
        hover_point(normal['x'],normal['y'])
        hovered=wait(lambda: (value if (value:=primary_button_metrics())['background']!=normal['background'] else None), 'button hover palette')
        assert hovered['contrast']>=4.5 and hovered['transform']=='none' and abs(hovered['top']-normal['top'])<0.1, (theme_id,hovered)
        if theme_id in ['github-dark','github-light']:
            screenshot(theme_id + '.png')
    # Theme previews update immediately. External file edits must wait for the
    # preference write rather than racing its revision-checked save.
    wait_saved_theme('dracula')
    def choose_terminal_theme(value):
        click('[data-settings-page="terminal"]')
        picker = '.custom-select:has([data-field="config-terminal-theme"])'
        click(f'{picker} .custom-select-trigger')
        click(f'{picker} [data-value="{value}"]')
        click('[data-form="config-settings"] button[type="submit"]')
        wait(lambda: read("return document.querySelector('[data-config-notice]')?.textContent === 'Settings saved.';"), 'terminal theme saved')
    def terminal_uses_separate_theme():
        return read("""
          const style = getComputedStyle(document.documentElement);
          return style.getPropertyValue('--terminal-background').trim() === '#0a0a0b'
            && style.getPropertyValue('--terminal-foreground').trim() === '#d6d1c4';
        """)
    def terminal_canvas_matches_background():
        return read("""
          const canvas = document.querySelector('.terminal-host:not([hidden]) canvas');
          if (!canvas || canvas.width < 2 || canvas.height < 2) return false;
          const background = getComputedStyle(document.documentElement).getPropertyValue('--terminal-background').trim();
          const rgba = canvas.getContext('2d').getImageData(canvas.width - 2, canvas.height - 2, 1, 1).data;
          const color = '#' + [...rgba.slice(0, 3)].map(channel => channel.toString(16).padStart(2, '0')).join('');
          return rgba[3] === 255 && color === background;
        """)
    choose_terminal_theme('ternway-dark')
    wait(lambda: terminal_uses_separate_theme() and terminal_canvas_matches_background(), 'explicit terminal preset colors painted')
    assert any(line.strip() == 'theme = ternway-dark' for line in (config / 'config').read_text().splitlines())
    click('[data-settings-page="appearance"]')
    native_ui_review.select_theme(globals(), 'github-light')
    wait_saved_theme('github-light')
    assert terminal_uses_separate_theme()
    choose_terminal_theme('')
    wait(lambda: terminal_matches_app('github-light') and terminal_canvas_matches_background(), 'terminal settings restore and paint app matching')
    assert read("return document.querySelector('.terminal-layer').textContent.includes(arguments[0]);", terminal_theme_marker)
    check('Terminal settings can save an independent palette and restore Match app theme without replacing the live shell')
    click('[data-settings-page="appearance"]')
    native_ui_review.select_theme(globals(), 'dracula')
    wait_saved_theme('dracula')
    original_config = (config / 'config').read_text()
    (config / 'config').write_text(original_config + 'background = #123456\n')
    wait(lambda: read("return getComputedStyle(document.documentElement).getPropertyValue('--terminal-background').trim()==='#123456';"), 'explicit terminal color applied')
    native_ui_review.select_theme(globals(), 'github-light')
    wait(lambda: read("return document.querySelector('#app').dataset.colorTheme==='github-light' && getComputedStyle(document.documentElement).getPropertyValue('--terminal-background').trim()==='#123456';"), 'terminal config color survives workspace theme change')
    wait_saved_theme('github-light')
    # Appearance choices now persist to this file. Remove only the terminal
    # color override so the current workspace theme remains selected.
    current_config = (config / 'config').read_text()
    (config / 'config').write_text('\n'.join(line for line in current_config.splitlines() if line.partition('=')[0].strip() != 'background') + '\n')
    wait(lambda: terminal_matches_app('github-light'), 'terminal matches app again after removing color override')
    native_ui_review.select_theme(globals(), 'github-dark-dimmed')
    wait(lambda: terminal_matches_app('github-dark-dimmed'), 'dimmed palette restored')
    wait_saved_theme('github-dark-dimmed')
    check('terminal background and text match 10 app themes live, and primary buttons retain contrast and geometry')
    click('[data-action="close-modal"]')
    switch_theme()
    wait(lambda: read("return document.querySelector('#app').dataset.colorTheme==='github-light';") and saved_theme_is('github-light'), 'global toggle applies and saves the light theme')
    switch_theme()
    wait(lambda: read("return document.querySelector('#app').dataset.colorTheme==='github-dark-dimmed';") and saved_theme_is('github-dark-dimmed'), 'global toggle restores and saves the chosen dark variant')
    check("settings order and native dark-mode controls")

    click('[data-action="add-server"]')
    type_into('[data-form="server"] [name="name"]', 'CI save only')
    type_into('[data-form="server"] [name="host"]', '127.0.0.1')
    type_into('[data-form="server"] [name="username"]', 'qa')
    type_into('[data-form="server"] [name="port"]', str(port))
    click('[data-form="server"] label:has([name="passwordProvider"]) .custom-select-trigger')
    click('.custom-select.open [data-value="local"]')
    type_into('[data-form="server"] [name="password"]', 'disposable privacy fixture')
    invoke('lock_credentials')
    wait(lambda: read("return !!document.querySelector('[data-form=server]') && document.querySelector('[data-form=server] [name=password]').value==='';"), 'credential lock clears secrets without losing the draft')
    assert read("return document.querySelector('[data-form=server] [name=name]').value==='CI save only' && document.querySelector('[data-form=server] [name=host]').value==='127.0.0.1';")
    check('credential locking clears password fields and retains the unsaved connection')
    click('[data-form="server"] button[type="submit"]')
    wait(lambda: not shown('[data-form="server"]'), "save-only connection")
    assert len(invoke("get_state")["servers"]) == 1
    trap.settimeout(0.1)
    try:
        connection, _ = trap.accept()
        connection.close()
        raise AssertionError("Saving a connection contacted the SSH host")
    except socket.timeout:
        pass
    check("password profile saves without contacting its host or asking for credentials")

    for attempt in range(2):
        click('[aria-label="Connection library actions"]')
        click('[data-action="import-ssh-config"]')
        type_into('[data-form="ssh-import"] [name="path"]', str(ssh_config))
        click('[data-action="load-ssh-config"]')
        wait(lambda: read("return document.querySelectorAll('.import-host').length===2;"), "SSH config preview")
        assert read("return Array.from(document.querySelectorAll('.import-host')).filter(el=>el.textContent.includes('github.com')).every(el=>!el.querySelector('input').checked);")
        contrast = read(r"""
          const el=document.querySelector('.import-host strong');
          const rgb=value=>(value.match(/[\d.]+/g)||[]).map(Number);
          const fg=rgb(getComputedStyle(el).color);
          let bg; for(let node=el;node;node=node.parentElement){const value=rgb(getComputedStyle(node).backgroundColor);if(value.length===3 || value[3]>0.99){bg=value;break;}}
          const lum=values=>values.slice(0,3).map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[0.2126,0.7152,0.0722][i],0);
          const a=lum(fg),b=lum(bg);return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
        """)
        assert contrast >= 4.5, f"Dark import text contrast is too low: {contrast}"
        click('[data-form="ssh-import"] button[type="submit"]')
        wait(lambda: len(invoke("get_state")["servers"]) == 2, "duplicate-safe import")
        wait(lambda: read("return document.querySelector('[data-import-error]')?.textContent.includes('ready in the library');"), "visible import completion")
        screenshot(f"ssh-import-dark-{attempt}.png")
        click('[data-action="close-modal"]')
    check("native SSH import excludes Git by default, stays readable and deduplicates repeat imports")

    saved_connection = next(server for server in invoke('get_state')['servers'] if server['name'] == 'CI save only')
    def folder_selector(path):
        return f'.connection-folder[data-folder="{path}"]'
    def create_folder(parent, name):
        execute("window.__folderContent = document.querySelector('.content-area');")
        click(f'[data-action="create-connection-folder"][data-parent="{parent}"]')
        type_into('[data-form="input-prompt"] [name="value"]', name)
        click('[data-form="input-prompt"] button[type="submit"]')
        path = f'{parent}/{name}' if parent else name
        wait(lambda: path in invoke('get_state')['connectionFolders'], 'inline folder create')
        wait(lambda: shown(folder_selector(path)), 'created folder rendered')
        assert read("return window.__folderContent === document.querySelector('.content-area');"), 'Folder dialog preserves the active terminal/tool DOM'
    def sidebar_drag(source, target, after=False):
        wait(lambda: shown(source) and shown(target), 'drag source and target rendered after persistence')
        execute("window.__organizationContent = document.querySelector('.content-area');")
        points = execute("const a=document.querySelector(arguments[0]),b=document.querySelector(arguments[1]);a.scrollIntoView({block:'nearest'});b.scrollIntoView({block:'nearest'});const r=a.getBoundingClientRect(),s=b.getBoundingClientRect();return {x:r.left+25,y:r.top+r.height/2,tx:s.left+25,ty:s.top+s.height*(arguments[2] ? 0.75 : 0.25)};", source, target, after,idempotent=True)
        request('POST', f'/session/{session}/actions', {'actions':[{'type':'pointer','id':'sidebar-drag','parameters':{'pointerType':'mouse'},'actions':[
          {'type':'pointerMove','duration':0,'origin':'viewport','x':int(points['x']),'y':int(points['y'])},
          {'type':'pointerDown','button':0},
          {'type':'pointerMove','duration':400,'origin':'viewport','x':int(points['tx']),'y':int(points['ty'])},
          {'type':'pointerUp','button':0}]}]})
        assert read("return window.__organizationContent === document.querySelector('.content-area');"), 'Organization preserves the active terminal/tool DOM'
    assert not shown('[data-action="connection-order"]') and not shown('[data-action="connection-folders"]')
    click('[data-action="folder-actions"][data-folder=""]')
    assert not shown('[data-action="delete-connection-folder"][data-folder=""]')
    click('[data-action="rename-connection-folder"][data-folder=""]')
    type_into('[data-form="input-prompt"] [name="value"]', 'Home')
    click('[data-form="input-prompt"] button[type="submit"]')
    wait(lambda: invoke('get_state')['defaultConnectionFolder']=='Home', 'rename default folder')
    create_folder('', 'Work')
    create_folder('Work', 'Production')
    sidebar_drag(f'.server-item[data-server-id="{saved_connection["id"]}"]', '[data-folder-path="Work/Production"]')
    wait(lambda: next(server for server in invoke('get_state')['servers'] if server['id']==saved_connection['id'])['groupName']=='Work/Production', 'drag connection into nested folder')
    click('[data-action="folder-actions"][data-folder="Work"]')
    click('[data-action="rename-connection-folder"][data-folder="Work"]')
    type_into('[data-form="input-prompt"] [name="value"]', 'Company')
    click('[data-form="input-prompt"] button[type="submit"]')
    wait(lambda: 'Company/Production' in invoke('get_state')['connectionFolders'], 'rename folder subtree inline')
    create_folder('', 'Temporary')
    sidebar_drag('[data-folder-path="Temporary"]', '[data-folder-path="Company"]')
    wait(lambda: invoke('get_state')['connectionFolderOrder'][:1]==['Temporary'], 'drag folder order persists')
    other_connection = next(server for server in invoke('get_state')['servers'] if server['id']!=saved_connection['id'])
    sidebar_drag(f'.server-item[data-server-id="{other_connection["id"]}"]', '[data-folder-path="Temporary"]')
    wait(lambda: next(server for server in invoke('get_state')['servers'] if server['id']==other_connection['id'])['groupName']=='Temporary', 'move connection before folder removal')
    click('[data-action="folder-actions"][data-folder="Temporary"]')
    click('[data-action="delete-connection-folder"][data-folder="Temporary"]')
    click('[data-action="accept-app-dialog"]')
    wait(lambda: 'Temporary' not in invoke('get_state')['connectionFolders'], 'folder removed')
    assert next(server for server in invoke('get_state')['servers'] if server['id']==other_connection['id'])['groupName'] is None
    wait(lambda: shown(f'.default-folder .server-item[data-server-id="{other_connection["id"]}"]'), 'deleted-folder contents rendered in default folder')
    sidebar_drag(f'.server-item[data-server-id="{other_connection["id"]}"]', '[data-folder-path="Company/Production"]')
    wait(lambda: next(server for server in invoke('get_state')['servers'] if server['id']==other_connection['id'])['groupName']=='Company/Production', 'move back from default folder')
    def rendered_connection_order():
        order=read("return Array.from(document.querySelectorAll('[data-connection-group=\"folder:company/production\"] .server-item')).map(row=>row.dataset.serverId);")
        return order if len(order)==2 else None
    original_order = wait(rendered_connection_order, 'both moved connections rendered before reordering')
    sidebar_drag(f'.server-item[data-server-id="{original_order[0]}"]', f'.server-item[data-server-id="{original_order[1]}"]', after=True)
    wait(lambda: invoke('get_state')['connectionOrder']==list(reversed(original_order)), 'drag connection order persists')
    click('[data-action="create-connection-folder"][data-parent=""]')
    click('[data-form="input-prompt"] [data-action="close-modal"]')
    assert shown('[data-folder-path=""]'), 'Cancel returns to inline folder controls'
    assert read("return document.querySelector('.connection-folder .server-item-copy').getBoundingClientRect().width >= 100;"), 'Nested names retain room'
    screenshot('connection-folders.png')
    screenshot('connection-order-folders.png')
    check('inline folders create, rename, drag and delete without replacing the active terminal; protected default receives removed-folder contents; connection drag order persists')

    backup = root / "library.json"
    invoke("export_library_backup", path=str(backup), includeSecrets=False)
    archive = json.loads(backup.read_text())
    assert archive["version"] == 1 and archive["encryptedVault"] is None
    assert len(archive["tables"]["servers"]) == 2
    check("library export uses real IPC and excludes saved secrets by default")

    fixture_root = root / 'ssh-fixture'
    fixture_root.mkdir(mode=0o700)
    fixture_log = (artifacts / 'ssh-fixture.log').open('w')
    fixture = subprocess.Popen([sys.executable, 'tests/fixtures/ssh_password_server.py', 'features', str(fixture_root)], stdout=subprocess.PIPE, stderr=fixture_log, text=True)
    assert select.select([fixture.stdout], [], [], 15)[0], 'SSH fixture startup timed out'
    fixture_port = int(fixture.stdout.readline().strip())
    click('[data-action="add-server"]')
    type_into('[data-form="server"] [name="name"]', 'CI fixture SSH')
    type_into('[data-form="server"] [name="host"]', '127.0.0.1')
    type_into('[data-form="server"] [name="username"]', 'qa')
    type_into('[data-form="server"] [name="port"]', str(fixture_port))
    click('[data-connection-appearance] summary')
    type_into('[name="appearanceLabel"]', 'Staging')
    click('[data-connection-appearance] .custom-select-trigger')
    click('[data-connection-appearance] [data-value="amber"]')
    click('[data-action="save-and-test"]')
    wait(lambda: shown('[data-action="trust-host-key"]'), 'fixture host-key review')
    import hashlib
    host_key = (fixture_root / 'known_hosts').read_text().split()[2]
    fingerprint = 'SHA256:' + base64.b64encode(hashlib.sha256(base64.b64decode(host_key)).digest()).decode().rstrip('=')
    assert read('return document.body.textContent.includes(arguments[0]);', fingerprint), 'Trust prompt must identify the generated fixture host key'
    click('[data-action="trust-host-key"]')
    wait(lambda: shown('[data-form="ssh-password"]'), 'password login prompt')
    type_into('[data-form="ssh-password"] [name="password"]', 'incorrect fixture password')
    click('[data-form="ssh-password"] button[type="submit"]')
    wait(lambda: read("return document.querySelector('.workspace-connection-status')?.textContent.includes('Connection failed');"), 'rejected password leaves a retryable connection')
    native_workspace_actions_review.review_recovery(globals(), native_workspace_actions_review.RECONNECT, 'workspace-actions-reconnect-failed.png')
    native_workspace_actions_review.keyboard_focus(globals(), '[data-action="find-terminal"]', native_workspace_actions_review.RECONNECT, backwards=True)
    native_workspace_actions_review.press_key(globals(), '\ue007')
    wait(lambda: shown('[data-form="ssh-password"]'), 'password prompt after rejected credentials')
    type_into('[data-form="ssh-password"] [name="password"]', ' fixture SSH password ')
    click('[data-form="ssh-password"] button[type="submit"]')
    wait(lambda: read("return document.querySelector('.terminal-layer')?.textContent.includes('fixture-terminal-ready');"), 'interactive SSH terminal output')
    assert read("return document.querySelector('.workspace-nav [aria-current=page]').dataset.view==='terminal';")
    assert read("""
        return ['.server-item', '.workspace-tab'].every(selector => {
            const element = document.querySelector(selector + '[data-connection-accent=amber]');
            return element?.querySelector('.connection-label')?.textContent === 'Staging'
                && !!getComputedStyle(element).getPropertyValue('--connection-marker');
        });
    """), 'saved label and accent appear in both the library and workspace tab'
    assert read("""
        const row = document.querySelector('.server-item[data-connection-accent]');
        const label = row.querySelector('.connection-label');
        const status = row.querySelector('.connection-dot');
        return getComputedStyle(row).boxShadow.includes('inset') && !!label.getClientRects().length
          && status.nextElementSibling.classList.contains('server-item-actions') && getComputedStyle(status).position === 'static';
    """), 'the connection row separates its environment marker and status'
    if not shown('[data-field="server-search"]'):
        click('[data-sidebar-search]')
    type_into('[data-field="server-search"]', 'staging')
    wait(lambda: read("return [...document.querySelectorAll('.server-item')].map(row => row.querySelector('.connection-label')?.textContent).join()==='Staging';"), 'connection library matches the appearance label')
    click('[data-action="clear-connection-search"]')
    wait(lambda: read("return document.querySelector('[data-field=server-search]').value==='';"), 'clearing search')
    check('saved connection labels and accents appear in the library and workspace tab, and search matches the label')
    click('[data-action="workspace-home"]')
    wait(lambda: shown('.host-card'), 'saved host cards on the Hosts page')
    click('.host-card-cell:first-child .host-card-actions')
    wait(lambda: shown('.hosts-inspector[data-positioned]'), 'host actions button opens the same controls')
    native_workspace_actions_review.press_key(globals(), '\ue00c')
    assert read("return document.activeElement?.classList.contains('host-card-actions');")
    fixture_host = next(row for row in invoke('get_state')['servers'] if row['name'] == 'CI fixture SSH')
    fixture_card = f'.host-card[data-library-host="{fixture_host["id"]}"]'
    assert execute("document.querySelector(arguments[0]).focus(); return true;", fixture_card)
    native_workspace_actions_review.press_key(globals(), '\ue03a', backwards=True)
    wait(lambda: shown('.hosts-inspector[data-positioned]'), 'Shift-F10 opens the focused host actions')
    assert read("return document.querySelector('.hosts-inspector [data-action=connect-library-host]').textContent.trim() === 'Open workspace';")
    assert execute("document.querySelector('[data-field=hosts-search]').focus(); return true;")
    type_into('[data-field="hosts-search"]', 'no QA host matches this')
    assert not shown('.hosts-inspector') and not shown(fixture_card)
    type_into('[data-field="hosts-search"]', 'CI fixture SSH')
    assert shown(fixture_card) and not shown('.hosts-inspector')
    assert read("return document.activeElement?.dataset.field === 'hosts-search';")
    type_into('[data-field="hosts-search"]', '')
    click(fixture_card)
    wait(lambda: read("return document.querySelector('.terminal-layer')?.textContent.includes('fixture-terminal-ready');"), 'primary host click returns to its SSH terminal')
    row = f'.server-item[data-server-id="{fixture_host["id"]}"]'
    assert execute("document.querySelector(arguments[0]).focus(); return true;", row)
    native_workspace_actions_review.press_key(globals(), '\ue03a', backwards=True)
    wait(lambda: shown('.workspace-menu [data-server-action="edit"]'), 'Shift-F10 opens the sidebar host context menu')
    native_workspace_actions_review.press_key(globals(), '\ue00c')
    native_workspace_actions_review.press_key(globals(), '\ue004')
    assert read("return document.activeElement?.classList.contains('server-action');")
    native_workspace_actions_review.press_key(globals(), '\ue007')
    wait(lambda: shown('.workspace-menu [data-server-action="edit"]'), 'Enter on the sidebar actions button opens its menu')
    native_workspace_actions_review.press_key(globals(), '\ue00c')
    check('host cards connect directly, and keyboard and action buttons expose host controls')
    select_server_view('logs')
    wait(lambda: read("return document.querySelector('[data-log-output=workspace]')?.textContent.includes('fixture service started');"), 'Logs works before opening Overview')
    select_server_view('dashboard')
    wait(lambda: read("return document.body.textContent.includes('fixture-linux');"), 'authenticated overview')
    system_disk = read("return Array.from(document.querySelectorAll('.stat-card')).find(el=>el.textContent.includes('System disk'))?.textContent;")
    assert 'used' in system_disk and '/run' not in system_disk, system_disk
    check('real SSH terminal-first sign-in, host-key review, rejected-password recovery and root-filesystem overview')
    import native_host_resources_review
    resource_host = next(row for row in invoke('get_state')['servers'] if row['name'] == 'CI fixture SSH')
    native_host_resources_review.run(globals(), resource_host['id'])
    select_server_view('terminal')
    import native_sidebar_review
    native_sidebar_review.run(globals())
    native_workspace_actions_review.review_desktop(globals())
    native_page_layout_review.review_connected(globals())
    native_action_review.connected(globals())
    def check_tab_alignment():
        def measured():
            return read("const work=[...document.querySelectorAll('.workspace-tab')].map(el=>{const r=el.getBoundingClientRect();return {height:r.height,top:r.top};});const terms=[...document.querySelectorAll('.term-tab')].map(el=>el.getBoundingClientRect().height);const visible=[...document.querySelectorAll('.workspace-tabs .workspace-tab.active,.terminal-tab-list .term-tab.active')].every(el=>{const a=el.getBoundingClientRect(),b=el.parentElement.getBoundingClientRect();return a.left>=b.left-1&&a.right<=b.right+1;});return {work,terms,visible,nested:document.querySelectorAll('button button').length};")
        geometry = wait(lambda: (value if (value:=measured())['visible'] else None), 'selected tab and close control stay visible after resize')
        assert geometry['work'] and all(abs(tab['height']-31)<1 for tab in geometry['work']), geometry
        assert max(tab['top'] for tab in geometry['work'])-min(tab['top'] for tab in geometry['work'])<1, geometry
        assert all(abs(height-31)<1 for height in geometry['terms']), geometry
        assert geometry['nested']==0, geometry
    check_tab_alignment()
    workspace_point=read("const rect=document.querySelector('.workspace-tab.active:not(.workspace-tab-local)').getBoundingClientRect();return {x:rect.left+60,y:rect.top+rect.height/2};")
    request('POST', f'/session/{session}/actions', {'actions':[{'type':'pointer','id':'workspace-rename','parameters':{'pointerType':'mouse'},'actions':[
      {'type':'pointerMove','duration':0,'origin':'viewport','x':int(workspace_point['x']),'y':int(workspace_point['y'])},
      {'type':'pointerDown','button':0},{'type':'pointerUp','button':0},{'type':'pause','duration':100},
      {'type':'pointerDown','button':0},{'type':'pointerUp','button':0}]}]})
    wait(lambda: shown('[data-form="workspace-tab-rename"]'), 'double-click renames selected workspace without rebuilding its click target')
    type_into('[data-form="workspace-tab-rename"] [name="label"]', 'QA remote')
    click('[data-form="workspace-tab-rename"] button[type="submit"]')
    wait(lambda: read("return document.querySelector('.workspace-tab.active .workspace-tab-copy')?.textContent==='QA remote';"), 'workspace label saved')
    def remote_input(text):
        target = read("return document.querySelector('.terminal-host:not([hidden]) .ghostty-input');")
        request('POST', f'/session/{session}/element/{target["element-6066-11e4-a52e-4f735466cecf"]}/value', {'text':text})
    execute("""
        const clipboard = new DataTransfer();
        clipboard.setData('text/plain', 'x'.repeat(1024 * 1024 + 1));
        document.querySelector('.terminal-host:not([hidden]) .ghostty-input')
            .dispatchEvent(new ClipboardEvent('paste', {clipboardData: clipboard, bubbles: true, cancelable: true}));
    """)
    wait(lambda: read("return document.querySelector('.app-toast')?.textContent.includes('Paste exceeds 1 MiB');"), 'oversized terminal paste explains why it was rejected')
    remote_input('CI_REMOTE_λ_漢字\n')
    wait(lambda: read("return document.querySelector('.terminal-layer')?.textContent.includes('CI_REMOTE_λ_漢字');"), 'SSH input and UTF-8 echo')
    if os.environ.get('TERNWAY_GUI_SSH_STRESS'):
        remote_input('fixture-stall-keepalives\n')
        wait(lambda: read("return document.querySelector('.terminal-layer')?.textContent.includes('fixture-stalled');"), 'SSH fixture begins holding keepalive replies')
        wait(lambda: read("return document.querySelector('.terminal-layer')?.textContent.includes('No response from the SSH');"), 'SSH terminal reports a silent outage', timeout=55)
        old_group = read("return document.querySelector('.term-tab.active').dataset.tabGroup;")
        invoke('lock_credentials')
        click('[data-action="reconnect-terminal"]')
        wait(lambda: shown('[data-form="ssh-password"]'), 'outage reconnect asks for credentials after locking')
        click('[data-form="ssh-password"] [data-action="close-modal"]')
        wait(lambda: read("return document.querySelector('.term-tab.active')?.dataset.tabGroup === arguments[0] && document.querySelector('.terminal-layer')?.textContent.includes('Reconnect cancelled');", old_group), 'cancelled reconnect keeps the original terminal tab')
        click('[data-action="reconnect-terminal"]')
        wait(lambda: shown('[data-form="ssh-password"]'), 'retry prompts for SSH credentials')
        type_into('[data-form="ssh-password"] [name="password"]', ' fixture SSH password ')
        click('[data-form="ssh-password"] button[type="submit"]')
        wait(lambda: read("return document.querySelector('.term-tab.active')?.dataset.tabGroup === arguments[0] && document.querySelector('.terminal-layer')?.textContent.includes('fixture-terminal-ready');", old_group), 'new shell after a silent SSH outage')
        check('managed SSH detects a silent outage, retains the tab after cancellation, and reconnects to a fresh session')
    for width, height in [(1400, 900), (820, 650), (640, 480)]:
        request('POST', f'/session/{session}/window/rect', {'width':width, 'height':height})
        wait(lambda: read('return Math.abs(window.innerWidth-arguments[0])<=16;', width), 'resized remote terminal viewport')
        check_tab_alignment()
        compact_terminal_geometry()
        if width == 640:
            native_workspace_actions_review.review_compact(globals())
        assert read("""
            const workspace = document.querySelector('.workspace-tab.active');
            const session = document.querySelector('.term-tab.active');
            const strip = session.closest('.terminal-session-bar').getBoundingClientRect();
            const tab = session.getBoundingClientRect();
            return getComputedStyle(workspace).borderLeftWidth === '2px'
                && getComputedStyle(session).backgroundColor !== getComputedStyle(session.closest('.terminal-session-bar')).backgroundColor
                && tab.top >= strip.top && tab.bottom <= strip.bottom;
        """), 'workspace accent and session surface distinguish the two tab bars'
    assert read("""
        const header = document.querySelector('.workspace-host');
        return header.getBoundingClientRect().height <= 46
            && !!header.querySelector('.workspace-endpoint').getClientRects().length
            && !!header.querySelector('.workspace-connection-status').getClientRects().length;
    """), 'compact server header fits on one line'
    click('[aria-label="Connection actions"]')
    check_layout('.workspace-menu', 'connection-actions-menu')
    assert read("return document.querySelector('.workspace-menu-address')?.textContent === arguments[0];", f'qa@127.0.0.1:{fixture_port}')
    execute("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));")
    check('compact server header saves space and keeps the complete address in its menu')
    screenshot('remote-terminal-compact.png')
    click('[aria-label="Terminal actions"]')
    click('[data-action="clear-terminal"]')
    live_group = read("return document.querySelector('.term-tab.active').dataset.tabGroup;")
    live_pane = read("return document.querySelector('.term-tab.active').dataset.terminalTab;")
    click('[data-action="reconnect-terminal"]')
    wait(lambda: read("return document.querySelector('.term-tab.active').dataset.terminalTab !== arguments[0] && !document.querySelector('[data-action=\"reconnect-terminal\"]').disabled;", live_pane), 'live reconnect replaces the session in the same tab')
    assert read("return document.querySelector('.term-tab.active').dataset.tabGroup;") == live_group
    wait(lambda: read("return document.querySelector('.terminal-layer')?.textContent.includes('fixture-terminal-ready');"), 'live reconnected shell ready')
    remote_input('exit\n')
    wait(lambda: read("return document.querySelector('.terminal-session-status')?.textContent.includes('Disconnected');"), 'disconnected terminal keeps reconnect accessible')
    assert read("return document.querySelector('.workspace-nav [data-view=dashboard]')?.disabled===false && document.querySelector('.workspace-nav [data-view=files]')?.disabled===false;"), 'Exiting a shell must not disable tools on its still-authenticated SSH connection'
    compact_terminal_geometry()
    native_workspace_actions_review.review_recovery(globals(), native_workspace_actions_review.RECONNECT, 'workspace-actions-reconnect-ended.png')
    exited_pane = read("return document.querySelector('.term-tab.active').dataset.terminalTab;")
    click('[data-action="reconnect-terminal"]')
    wait(lambda: read("return document.querySelector('.term-tab.active').dataset.terminalTab !== arguments[0] && !document.querySelector('[data-action=\"reconnect-terminal\"]').disabled;", exited_pane), 'disconnected reconnect replaces the exited session')
    wait(lambda: read("return document.querySelector('.terminal-layer')?.textContent.includes('fixture-terminal-ready');"), 'reconnected SSH terminal')
    assert not read("return document.querySelector('.terminal-layer')?.textContent.includes('CI_REMOTE_λ_漢字');"), 'Reconnect must not replay terminal input'
    remote_input('exit\n')
    wait(lambda: read("return document.querySelector('.terminal-session-status')?.textContent.includes('Disconnected');"), 'fixture terminal cleanup')
    assert read("return document.querySelector('.workspace-nav [data-view=dashboard]')?.disabled===false;"), 'SSH tools must remain available immediately after the last terminal exits'
    request('POST', f'/session/{session}/window/rect', {'width':1400, 'height':900})
    wait(lambda: read('return Math.abs(window.innerWidth-1400)<=16;'), 'desktop viewport restored after narrow terminal checks')
    select_server_view('dashboard')
    wait(lambda: read("return !!document.querySelector('.workspace-nav [aria-current=page][data-view=dashboard]') && !!document.querySelector('.page-head');"), 'overview restored before remote-tool navigation')
    screenshot('workspace-terminal-tabs.png')
    check('remote SSH terminal uses one compact control row and fills desktop/narrow windows, with working input, Clear and reconnect')
    tool_row_heights = []
    for view, expected_text in [
        ('processes', '/usr/bin/fixture --label two words'),
        ('services', 'failed.service'),
        ('disk', '/dev/root'),
        ('docker', 'fixture-web'),
        ('logs', 'fixture service started'),
        ('network', '[::]:239'),
        ('cron', 'system  fixture'),
        ('packages', 'Fixture package'),
        ('accounts', '/home/qa'),
    ]:
        select_server_view(view)
        wait(lambda: read("return document.querySelector('.content-area')?.textContent.includes(arguments[0]);", expected_text), f'{view} renders authenticated fixture data')
        assert not read("return !!document.querySelector('.error-panel');"), f'{view} showed an error'
        if view in ('processes', 'network'):
            tool_row_heights.append(read("""
                const table = document.querySelector('.tool-table-scroll');
                if (!table || getComputedStyle(table.querySelector('th')).position !== 'sticky' ||
                    getComputedStyle(table.querySelector('td.table-number')).textAlign !== 'right') return 0;
                return table.querySelector('tbody tr').getBoundingClientRect().height;
            """))
    select_server_view('dashboard')
    check('native remote-tool views render processes, failed services, disks, containers, logs, sockets, cron, packages and accounts')
    import native_saved_scripts_review
    script_host = next(row for row in invoke('get_state')['servers'] if row['name'] == 'CI fixture SSH')
    native_saved_scripts_review.run(globals(), script_host['id'])

    server = next(row for row in invoke('get_state')['servers'] if row['name'] == 'CI fixture SSH')
    server_id = server['id']
    invoke('remote_file_action', serverId=server_id, action='mkdir', path='/qa-files', target=None, mode=None)
    content = 'Real SFTP fixture: λ 漢字\n'
    invoke('write_remote_file', serverId=server_id, path='/qa-files/example.txt', content=content)
    assert invoke('read_remote_file', serverId=server_id, path='/qa-files/example.txt') == content
    invoke('remote_file_action', serverId=server_id, action='chmod', path='/qa-files/example.txt', target=None, mode='000')
    assert (fixture_root / 'files/qa-files/example.txt').stat().st_mode & 0o777 == 0
    invoke('remote_file_action', serverId=server_id, action='chmod', path='/qa-files/example.txt', target=None, mode='0644')
    invoke('remote_file_action', serverId=server_id, action='rename', path='/qa-files/example.txt', target='renamed.txt', mode=None)
    listing = invoke('list_remote_files', serverId=server_id, request={'path':'/qa-files','showHidden':False,'offset':0,'limit':100})
    assert any(row['name']=='renamed.txt' for row in listing['items'])
    select_server_view('files')
    native_directory_review.run(globals(), server_id)
    native_directory_review.review_workspace(globals(), server_id)
    scroll_folder = fixture_root / 'files' / 'qa-scroll'
    scroll_folder.mkdir()
    for index in range(24):
        (scroll_folder / f'entry-{index:02}.txt').write_text('scroll fixture\n')
    click('.file-table-search [data-action="refresh"]')
    click('.file-name-button[data-file-path="/qa-scroll"]')
    wait(lambda: read("return document.querySelectorAll('[data-file-row]').length === 24;"), 'files fixture is long enough to scroll')
    assert execute("""
        const region = document.querySelector('.tool-table-scroll');
        region.focus();
        region.scrollTop = 200;
        const top = region.querySelector('th').getBoundingClientRect().top - region.getBoundingClientRect().top;
        const row = region.querySelector('tbody tr').getBoundingClientRect().height;
        const aligned = region.scrollTop === 200 && Math.abs(top) <= 1 &&
            arguments[0].every(height => height > 0 && Math.abs(height - row) <= 1) &&
            getComputedStyle(region.querySelector('td.table-number')).textAlign === 'right';
        window.tableBeforeRefresh = region;
        region.closest('[data-file-drop]').querySelector('[data-action=refresh]').click();
        return aligned;
    """, tool_row_heights), 'Files, Processes, and Ports use sticky headers, aligned numbers, and the same row height'
    wait(lambda: read("""
        const region = document.querySelector('.tool-table-scroll');
        return region && region !== window.tableBeforeRefresh && document.activeElement === region && region.scrollTop === 200;
    """), 'refresh preserves table scroll and keyboard focus')
    click('.breadcrumbs [data-file-path="/"]')
    check('tool tables share row metrics and keep sticky headers, scroll position, and keyboard focus')
    click('.file-name-button[data-file-path="/qa-files"]')
    wait(lambda: shown('.file-name-button[data-file-edit="/qa-files/renamed.txt"]'), 'fixture file in browser')
    density_metrics = """
        const height = selector => document.querySelector(selector).getBoundingClientRect().height;
        return ['.server-item[data-connection-accent]', '.workspace-nav', '.file-table-search', 'tr[data-file-row]'].map(height);
    """
    standard_density = read(density_metrics)
    click('[data-action="credential-settings"]')
    click('[data-settings-page="appearance"]')
    native_ui_review.select_preference(globals(), 'interface-density', 'compact')
    wait(lambda: all(value < standard for value, standard in zip(read(density_metrics), standard_density)), 'Compact density reduces connection, toolbar and file row heights')
    native_ui_review.select_preference(globals(), 'interface-density', 'comfortable')
    wait(lambda: all(value > standard for value, standard in zip(read(density_metrics), standard_density)), 'Comfortable density increases connection, toolbar and file row heights')
    native_ui_review.select_preference(globals(), 'interface-density', 'default')
    wait(lambda: read(density_metrics) == standard_density, 'default Files and connection row spacing restored')
    click('.modal-settings [data-action="close-modal"]')
    check('density changes the measured connection, toolbar and file row heights')
    assert execute("""
        const filter = document.querySelector('[data-field=file-search]');
        const row = document.querySelector('tr[data-file-row]');
        const update = value => { filter.value = value; filter.setSelectionRange(2, 2); filter.dispatchEvent(new Event('input', {bubbles:true})); };
        filter.focus();
        update('absent');
        const empty = !row.isConnected && !document.querySelector('[data-file-empty]').hidden && document.querySelector('[data-file-count]').textContent==='0 items';
        update('RENAME');
        return empty && filter.isConnected && document.activeElement===filter && filter.selectionStart===2 && row.isConnected && !row.hidden
          && document.querySelector('[data-file-empty]').hidden && document.querySelector('[data-file-count]').textContent==='1 item';
    """)
    click('[aria-label="Actions for renamed.txt"]')
    assert shown('.workspace-menu [data-file-download="/qa-files/renamed.txt"]')
    check_layout('.workspace-menu', 'remote-file-actions-menu')
    click('.workspace-menu [data-file-edit="/qa-files/renamed.txt"]')
    wait(lambda: read("return document.querySelector('[data-field=editor-content]')?.value===arguments[0];", content), 'file edit from the action menu')
    click('.file-tab [data-action="close-editor"]')
    click('.breadcrumbs [data-file-path="/"]')
    check('file filtering retains the caret, updates the result count, and opens the correct file from its action menu')
    wait(lambda: shown('.file-name-button[data-file-path="/qa-files"]'), 'parent folder load completes')
    click('[aria-label="Actions for qa-files"]')
    click('.workspace-menu [data-file-delete="/qa-files"]')
    wait(lambda: shown('.app-dialog'), 'remote deletion confirmation is visible')
    check_layout('.app-dialog', 'remote-file-delete-confirmation')
    click('[data-action="accept-app-dialog"]')
    wait(lambda: not (fixture_root / 'files/qa-files').exists() and not shown('.file-name-button[data-file-path="/qa-files"]'), 'deleted folder disappears from SFTP listing')
    check('real SFTP create, UTF-8 edit, rename, listing and recursive delete stay within fixture files')
    upload = root / 'fixture-upload.bin'
    upload.write_bytes(bytes(range(256)) * 32768)
    job = invoke('enqueue_transfer', serverId=server_id, direction='upload', localPath=str(upload), remotePath='/')
    select_server_view('files')
    wait(lambda: shown('[data-file-drop]'), 'remote file browser')
    click('[data-action="toggle-transfer-queue"]')
    wait(lambda: shown('#transfer-drawer .transfer-job'), 'populated transfer drawer')
    check_layout('#transfer-drawer', 'populated-transfer-drawer')
    click('[data-action="run-transfer-queue"]')
    wait(lambda: any(p.stat().st_size > 0 for p in (fixture_root / 'files').glob('.fixture-upload.bin.*.part')), 'partial upload before pause')
    open_local()
    click('#transfer-drawer [data-action="cancel-transfer"]')
    wait(lambda: any(row['id']==job['id'] and row['status']=='paused' for row in invoke('list_transfer_jobs')), 'pause reaches the running transfer')
    assert not (fixture_root / 'files' / upload.name).exists(), 'Paused upload must not publish a partial destination'
    click('[data-job-action="retry"]')
    wait(lambda: any(row['id']==job['id'] and row['status']=='complete' for row in invoke('list_transfer_jobs')), 'resume verifies the checkpoint and finishes', timeout=60)
    assert (fixture_root / 'files' / upload.name).read_bytes() == upload.read_bytes()
    downloaded = root / 'fixture-downloaded.bin'
    job = invoke('enqueue_transfer', serverId=server_id, direction='download', localPath=str(downloaded), remotePath='/' + upload.name)
    click('[data-action="run-transfer-queue"]')
    wait(lambda: any(row['id']==job['id'] and row['status']=='complete' for row in invoke('list_transfer_jobs')), 'queued download finishes', timeout=60)
    assert downloaded.read_bytes() == upload.read_bytes()
    assert all(job['status']=='complete' for job in invoke('list_transfer_jobs'))
    check('native Pause and Retry controls resume real SFTP and commit identical binary upload/download data')
    click('[data-action="close-transfer-queue"]')
    click('.workspace-tab:not(.workspace-tab-local)[role="tab"]')
    native_sidebar_review.painted_layout(globals(), lambda: shown('[data-file-drop]') and not shown('.operation-banner'), 'remote Files workspace is ready again')
    click('.workspace-host [aria-label="Connection actions"]')
    click('[data-action="disconnect"]')
    wait(lambda: shown('[data-action="accept-app-dialog"]') or shown(native_workspace_actions_review.OPEN_TERMINAL), 'disconnect renders the confirmation or empty terminal')
    if shown('[data-action="accept-app-dialog"]'):
        click('[data-action="accept-app-dialog"]')
    native_workspace_actions_review.review_recovery(globals(), native_workspace_actions_review.OPEN_TERMINAL, 'workspace-actions-open-after-disconnect.png')
    check('connection failure, shell exit and explicit disconnect expose a prominent recovery action')
    open_local()
    preview = invoke('preview_library_backup', path=str(backup))
    assert preview['connections'] == 2 and not preview['includesSecrets']
    recovery = invoke('restore_library_backup', path=str(backup), checksum=preview['checksum'])
    assert Path(recovery).exists() and len(invoke('get_state')['servers']) == 2
    check('library restore uses checksum preview and retains an automatic rollback backup')

    click('[data-action="workspace-library"]')
    click('[data-action="save-workspace-layout"]')
    type_into('[data-form="input-prompt"] [name="value"]', 'CI native layout')
    click('[data-form="input-prompt"] button[type="submit"]')
    wait(lambda: any(row["name"] == "CI native layout" for row in invoke("list_workspaces")["entries"]), "named layout save")
    layouts = invoke("list_workspaces")["entries"]
    layout = next(row for row in layouts if row["name"] == "CI native layout")
    saved_layout = layout["layout"]
    # Show the same saved connection in the second window without starting SSH.
    saved_layout["workspaces"].append(
        {"id": "appearance-fixture", "serverId": saved_connection["id"], "label": "Appearance fixture"}
    )
    invoke("save_workspace", id=layout["id"], name=layout["name"], layout=saved_layout)
    click('[data-action="close-modal"]')
    new_window_label = invoke("new_workspace_window", layoutId=layout["id"])
    assert invoke('plugin:window|is_decorated', label=new_window_label)
    assert invoke('plugin:window|is_resizable', label=new_window_label)
    wait(lambda: len(request("GET", f"/session/{session}/window/handles")) >= 2, "second ordinary window")
    original_handle = request('GET', f'/session/{session}/window')
    for handle in request('GET', f'/session/{session}/window/handles'):
        request('POST', f'/session/{session}/window', {'handle':handle})
        check_startup_size()
        wait(lambda: shown('.workspace-header'), 'saved window has workspace chrome')
        check_layout('.workspace-header', 'saved-window-header')
        check_layout('.content-area', 'saved-window-content')
    request('POST', f'/session/{session}/window', {'handle':original_handle})
    check("named layout opens in another native window at a usable size")

    appearance_handle = next(handle for handle in request('GET', f'/session/{session}/window/handles') if handle != original_handle)
    request('POST', f'/session/{session}/window', {'handle':appearance_handle})
    appearance_tab = '.workspace-tab[aria-label^="Appearance fixture"]'
    appearance_row = f'.server-item[data-server-id="{saved_connection["id"]}"]'
    wait(lambda: shown(appearance_tab) and shown('.terminal-host'), 'second window loads the connection tab and local terminal')
    execute("window.appearanceNodes = [document.querySelector(arguments[0]), document.querySelector('.terminal-host')];", appearance_tab)
    for metadata in ({"label": "Production", "accent": "red"}, {"label": None, "accent": None}):
        request('POST', f'/session/{session}/window', {'handle':original_handle})
        draft = next(server for server in invoke("get_state")["servers"] if server["id"] == saved_connection["id"])
        invoke("save_server", draft={**draft, "appearance": metadata})
        request('POST', f'/session/{session}/window', {'handle':appearance_handle})
        wait(lambda: read("""
            const nodes = [document.querySelector(arguments[0]), document.querySelector(arguments[1])];
            const matches = el => el && (el.getAttribute('data-connection-accent') === arguments[2])
                && ((el.querySelector('.connection-label')?.textContent ?? null) === arguments[3]);
            return nodes.every(matches);
        """, appearance_tab, appearance_row, metadata["accent"], metadata["label"]), 'connection appearance update reaches both markers')
        assert read("return window.appearanceNodes[0] === document.querySelector(arguments[0]) && window.appearanceNodes[1] === document.querySelector('.terminal-host');", appearance_tab)
    request('POST', f'/session/{session}/window', {'handle':original_handle})
    check('editing and clearing connection appearance updates other windows without replacing the open tab or terminal')

    import native_import_review
    native_import_review.run(globals())
    import native_config_review
    native_config_review.run(globals())

    # Exercise the shipped JS updater and real UI with a simulated IPC installer.
    # No release download, package-manager command, or real restart runs here.
    update_handle = request('GET', f'/session/{session}/window')
    other_handle = next(handle for handle in request('GET', f'/session/{session}/window/handles') if handle != update_handle)
    request('POST', f'/session/{session}/window', {'handle':other_handle})
    wait(lambda: shown('[data-action="credential-settings"]'), 'other window bootstrap before shared update notice')
    request('POST', f'/session/{session}/window', {'handle':update_handle})
    execute("""
      const original = window.fetch;
      const fake = window.__ternwayUpdateTest = { original, checks:0, restarts:0 };
      const reply = (value, ok=true) => new Response(JSON.stringify(value), {headers:{'Content-Type':'application/json','Tauri-Response':ok?'ok':'error'}});
      // Tauri's invoke and IPC properties are immutable in a real webview.
      // Intercept the standard fetch transport instead of assigning to them.
      window.fetch = async (input, options) => {
        const url = new URL(typeof input==='string'?input:input.url);
        if(url.protocol!=='ipc:') return original(input,options);
        const command = decodeURIComponent(url.pathname.slice(1));
        if(!['app_metadata','plugin:updater|check','plugin:updater|download','plugin:updater|install','plugin:resources|close','request_app_restart'].includes(command)) return original(input,options);
        const args = JSON.parse(options.body);
        if(command==='app_metadata') {
          const response = await original(input,options);
          return reply({...await response.json(),updateUnsupportedReason:''});
        }
        if(command==='plugin:updater|check') { fake.checks++; return reply({rid:2140001,currentVersion:'0.3.2',version:'99.0.0-test',body:'Simulated update for native UI coverage'}); }
        if(command==='plugin:updater|download') {
          const channel = Number(args.onEvent.split(':')[1]);
          [{event:'Started',data:{contentLength:10}},{event:'Progress',data:{chunkLength:10}},{event:'Finished'}].forEach((message,index)=>window.__TAURI_INTERNALS__.runCallback(channel,{index,message}));
          window.__TAURI_INTERNALS__.runCallback(channel,{index:3,end:true});
          return reply(2140002);
        }
        if(command==='plugin:updater|install') return new Promise(resolve=>{fake.finishInstall=()=>resolve(reply(null));});
        if(command==='plugin:resources|close' && [2140001,2140002].includes(args.rid)) return reply(null);
        if(command==='request_app_restart') { fake.restarts++; return reply('Restart cancelled; all windows remain open',false); }
        return original(input,options);
      };
      return true;
    """)
    if shown('.backdrop [data-action="close-modal"]'):
        click('.backdrop [data-action="close-modal"]')
    click('[data-action="credential-settings"]')
    click('[data-settings-page="updates"]')
    click('[data-update-section] [data-action="check-updates"]')
    wait(lambda: shown('[data-action="install-update"]'), 'simulated update available')
    click('[data-action="install-update"]')
    wait(lambda: execute("return typeof window.__ternwayUpdateTest.finishInstall==='function';"), 'installer is pending')
    assert not shown('[data-action="restart-update"]'), 'No restart before installation completes'
    assert read("return document.querySelector('[aria-current=step]')?.textContent;") == 'Install'
    check_layout('.modal-updates', 'update-installing-dialog')
    screenshot('update-installing.png')
    click('.modal-updates [data-action="close-modal"]')
    assert shown('[data-update-notice] [data-action="check-updates"]'), 'Background update details stay accessible'
    execute("window.__ternwayUpdateTest.finishInstall(); return true;")
    wait(lambda: shown('[data-update-notice] [data-action="restart-update"]'), 'persistent restart-to-finish notice')
    check_layout('[data-update-notice]', 'update-restart-notice')
    assert read("return JSON.parse(localStorage.getItem('ternway-update-restart')).version;") == '99.0.0-test'
    request('POST', f'/session/{session}/window', {'handle':other_handle})
    wait(lambda: shown('[data-update-notice] [data-action="restart-update"]'), 'other window receives restart readiness')
    request('POST', f'/session/{session}/window', {'handle':update_handle})
    click('[data-update-notice] [data-action="restart-update"]')
    try:
        click('[data-action="cancel-app-dialog"]')
    except (http.client.RemoteDisconnected, urllib.error.URLError):
        # WebKit may reset transport while dismissing the modal. Do not replay
        # a potentially delivered click; verify its result through safe reads.
        wait(lambda: not shown('[data-action="cancel-app-dialog"]'), 'restart cancellation delivered before transport reset')
    assert read('return window.__ternwayUpdateTest.restarts;') == 0, 'Cancel leaves active terminals running'
    click('[data-action="credential-settings"]')
    click('[data-settings-page="updates"]')
    wait(lambda: shown('[data-update-section] [data-action="restart-update"]'), 'restart readiness survives settings navigation')
    assert not shown('[data-action="install-update"]')
    assert read('return window.__ternwayUpdateTest.checks;') == 1, 'Ready update is not checked or downloaded again'
    screenshot('update-restart-ready.png')
    click('[data-update-section] [data-action="restart-update"]')
    click('[data-action="accept-app-dialog"]')
    wait(lambda: read('return window.__ternwayUpdateTest.restarts===1;'), 'restart action reaches save-barrier command')
    wait(lambda: shown('[data-update-section] [data-action="restart-update"]'), 'cancelled shutdown keeps update ready')
    click('.modal-settings [data-action="close-modal"]')
    execute("window.fetch=window.__ternwayUpdateTest.original; localStorage.removeItem('ternway-update-restart'); delete window.__ternwayUpdateTest; return true;")
    check('updater distinguishes installation from restart, retains readiness across navigation and windows, and honours cancellation')

    request('POST', f'/session/{session}/window', {'handle':update_handle})
    open_local()
    if not shown('.terminal-host:not([hidden]) .ghostty-input'):
        click('[data-action="new-terminal"]')
    history_input=wait(lambda:element('.terminal-host:not([hidden]) .ghostty-input'), 'local history fixture')
    history_marker='REVIEW_RESTORED_HISTORY'
    history_escaped=''.join('\\%03o'%byte for byte in history_marker.encode())
    request('POST', f'/session/{session}/element/{history_input}/value', {'text': f"printf '{history_escaped}\\n'\n"})
    wait(lambda:read("return document.querySelector('.terminal-layer')?.textContent.includes(arguments[0]);",history_marker),'history before coordinated quit')
    sidebar_restart_config = native_sidebar_review.prepare_restart(globals())

    # Quit exercises the same all-window save barrier used by updater restart.
    data_dir = root / "data" / invoke("plugin:app|identifier")
    execute("setTimeout(()=>window.__TAURI_INTERNALS__.invoke('request_app_quit'),0); return true;")
    wait(lambda: (data_dir / "windows.json").exists() and len(json.loads((data_dir / "windows.json").read_text())) == 2, "window restore manifest")
    wait(lambda: (data_dir / "session.json").exists() and len(list((data_dir / "sessions").glob('*.json'))) >= 1, "every window saved before exit")
    def app_exited():
        try:
            handles=request("GET", f"/session/{session}/window/handles")
        except (RuntimeError, urllib.error.URLError, http.client.RemoteDisconnected):
            return True
        # Explicit command profiles are conservatively classified as running
        # jobs. Confirm only our disposable sessions, in every test window.
        for handle in handles:
            try:
                request('POST', f'/session/{session}/window', {'handle':handle})
                if shown('[data-action="accept-app-dialog"]'):
                    screenshot('shutdown-confirmation.png')
                    click('[data-action="accept-app-dialog"]')
            except (RuntimeError, urllib.error.URLError, http.client.RemoteDisconnected):
                pass # A window may close while the all-window barrier completes.
        return not handles
    wait(app_exited, "coordinated quit completed without killing the application")
    try:
        request("DELETE", f"/session/{session}")
    except (RuntimeError, urllib.error.URLError, http.client.RemoteDisconnected):
        pass
    session = None
    (data_dir / "transfers.json").write_text("damaged test queue")
    native_sidebar_review.seed_restart_layout(globals(), data_dir)
    start()
    check_startup_size()
    wait(lambda:read("return document.querySelector('#app')?.dataset.colorTheme==='github-dark-dimmed';"),'selected theme survives restart and restored webview reattaches')
    handles = wait(lambda: (items if len(items := request('GET', f'/session/{session}/window/handles')) == 2 else None), 'both native windows restore')
    history_handle = None
    for handle in handles:
        request('POST', f'/session/{session}/window', {'handle':handle})
        wait(lambda: read("return document.body.textContent.includes('Start session');"), f'restored dormant panes in {handle}')
        wait(lambda: read("return document.querySelector('.terminal-layer:not([hidden]) .ghostty-accessibility')?.textContent.includes('Saved layout.');"), f'restored terminal cells painted in {handle}')
        check_layout('.workspace-header', 'restored-window-header')
        check_layout('.content-area', 'restored-window-content')
        ids = read("return [...document.querySelectorAll('.term-tab')].map(el=>el.dataset.terminalTab);")
        assert all(value=='closed' for value in invoke('terminal_activities',sessionIds=ids).values()), 'Restored history must not start a process'
        if read("return document.body.textContent.includes(arguments[0]);", history_marker):
            history_handle = handle
    assert history_handle, 'opted-in history must restore as inert native cells'
    request('POST', f'/session/{session}/window', {'handle':history_handle})
    assert "retained" in invoke("transfer_queue_notice")
    assert any(path.read_text() == "damaged test queue" for path in data_dir.glob("transfers-recovery-*.json"))
    check("damaged transfer queue is retained without blocking native terminal startup")
    screenshot("restored-layout.png")
    check("all native windows save and reopen dormant with opted-in history and no command replay")
    native_sidebar_review.verify_restart(globals())
    review_host_right_clicks()
    (config / 'config').write_text(sidebar_restart_config)
    sidebar_restart_config = None
    (artifacts / "results.json").write_text(json.dumps({"backend": os.environ.get("GDK_BACKEND"), "checks": checks}, indent=2))
finally:
    (artifacts / 'layout.json').write_text(json.dumps({
        'backend': os.environ.get('GDK_BACKEND'), 'checks': layout_checks, 'activations': activations,
    }, indent=2))
    if sidebar_restart_config is not None:
        (config / 'config').write_text(sidebar_restart_config)
    if session:
        try:
            if verified_app: screenshot("final.png")
            request("DELETE", f"/session/{session}")
        except Exception as error:
            print(f"Cleanup observation: {error}", file=sys.stderr)
    trap.close()
    if fixture:
        fixture.terminate()
        try:
            fixture.wait(timeout=10)
        except subprocess.TimeoutExpired:
            fixture.kill()
            fixture.wait()
    if fixture_log:
        fixture_log.close()
    try:
        os.killpg(driver.pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        driver.wait(timeout=10)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(driver.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        driver.wait()
    log.close()
