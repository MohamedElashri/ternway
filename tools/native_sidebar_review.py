"""Exercise sidebar layout with native WebKit pointer/keyboard events and real config writes.

Call run(globals()) from native-gui-smoke.py after connecting the SSH fixture, while
its remote workspace is active. The harness owns the config, window, and terminals.
"""
import json
import sys


def painted_layout(g, test, description):
    g['wait'](test, description)
    # Native hit testing can lag a DOM grid change. Observe the new geometry,
    # then let it reach the compositor before delivering the next click.
    g['request']('POST', f"/session/{g['session']}/execute/async", {'script': "const done=arguments[arguments.length-1];requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)));", 'args': []}, idempotent=True)


def prepare_restart(g):
    """Use the suite's existing coordinated restart to verify durable preferences."""
    path = g['config'] / 'config'
    original = path.read_text()
    # The library restore test removes the authenticated fixture profile. Use an
    # owned surviving profile only as an inert saved-workspace reference.
    g['sidebar_restart_server_id'] = g['invoke']('get_state')['servers'][0]['id']
    keys = {'sidebar-width', 'sidebar-collapsed', 'tools-sidebar-width', 'tools-sidebar-collapsed'}
    base = '\n'.join(line for line in original.splitlines() if line.partition('=')[0].strip() not in keys) + '\n'
    path.write_text(base + 'sidebar-width = 310\nsidebar-collapsed = true\n')
    try:
        g['wait'](lambda: g['read']("return document.querySelector('[data-sidebar=connections]')?.dataset.compact==='true';"), 'compact connection preference applies before restart')
    except Exception:
        path.write_text(original)
        raise
    return original


def seed_restart_layout(g, data_dir):
    """Add an inert remote pane without connecting or starting a process."""
    path = data_dir / 'session.json'
    layout = json.loads(path.read_text())
    workspace, pane = 'qa-sidebar-dormant', 'qa-sidebar-dormant-pane'
    layout.setdefault('workspaces', []).append({'id': workspace, 'serverId': g['sidebar_restart_server_id'], 'label': 'Sidebar restore QA'})
    layout['groups'].append({'workspace': workspace, 'title': 'Sidebar restore QA', 'root': {'kind': 'leaf', 'terminalId': pane}, 'focusedId': pane, 'panes': {pane: {'snapshot': 'Dormant sidebar QA; no process started'}}})
    # Keep the existing active workspace/group and its history-marker assertion.
    path.write_text(json.dumps(layout))


def verify_restart(g):
    def desktop():
        g['request']('POST', f"/session/{g['session']}/window/rect", {'width': 1200, 'height': 780})
        painted_layout(g, lambda: g['read']("return Math.abs(innerWidth-1200)<=2;"), 'restored window has room for preferred sidebar widths')

    try:
        desktop()
        assert g['read']("return document.querySelector('[data-sidebar=connections]')?.dataset.compact==='true';"), 'connection collapse preference lost on restart'
        g['click']('[data-sidebar-toggle="connections"]')
        painted_layout(g, lambda: g['read']("return Math.round(document.querySelector('[data-sidebar=connections]').getBoundingClientRect().width)===310;"), 'preferred connection width survives restart')
        # A restored remote workspace remains dormant; selecting it must not start a shell.
        handles = g['request']('GET', f"/session/{g['session']}/window/handles")
        found = False
        for handle in handles:
            g['request']('POST', f"/session/{g['session']}/window", {'handle': handle})
            desktop()
            if g['shown']('.workspace-tab:not(.workspace-tab-local)[data-workspace-tab]'):
                g['click']('.workspace-tab:not(.workspace-tab-local)[data-workspace-tab]')
                painted_layout(g, lambda: g['shown']('.workspace-nav'), 'restored remote workspace has host navigation')
                assert not g['shown']('[data-sidebar="tools"]')
                ids = g['read']("return [...document.querySelectorAll('.term-tab')].map(el=>el.dataset.terminalTab);")
                assert all(value == 'closed' for value in g['invoke']('terminal_activities', sessionIds=ids).values()), 'sidebar persistence check started a dormant process'
                found = True
                break
        assert found, 'restored SSH workspace required for the dormant session check'
        g['screenshot']('sidebar-preferences-restored.png')
        g['check']('connection width and collapse preference survive coordinated quit and restart')
    except Exception:
        try:
            g['screenshot']('sidebar-restart-failure.png')
            evidence = {'config': (g['config'] / 'config').read_text(), 'dom': g['read']("return {width:innerWidth,height:innerHeight,panels:[...document.querySelectorAll('[data-sidebar]')].map(el=>({side:el.dataset.sidebar,compact:el.dataset.compact,width:el.getBoundingClientRect().width})),error:document.querySelector('.app-toast')?.textContent};")}
            (g['artifacts'] / 'sidebar-restart-failure.json').write_text(json.dumps(evidence, indent=2))
        except Exception as capture_error:
            print(f'Sidebar restart evidence observation: {capture_error}', file=sys.stderr)
        raise


def run(g):
    path = g['config'] / 'config'
    original = path.read_text()
    rect = g['request']('GET', f"/session/{g['session']}/window/rect")
    keys = {'sidebar-width', 'sidebar-collapsed', 'tools-sidebar-width', 'tools-sidebar-collapsed'}
    base = '\n'.join(line for line in original.splitlines() if line.partition('=')[0].strip() not in keys) + '\n'

    def layout(extra):
        path.write_text(base + extra)

    def width(side):
        return g['read']("return Math.round(document.querySelector('[data-sidebar='+arguments[0]+']').getBoundingClientRect().width);", side)

    def compact(side):
        return g['read']("return document.querySelector('[data-sidebar='+arguments[0]+']')?.dataset.compact==='true';", side)

    def key(value, down=True, up=True):
        actions = ([{'type': 'keyDown', 'value': value}] if down else []) + ([{'type': 'keyUp', 'value': value}] if up else [])
        g['request']('POST', f"/session/{g['session']}/actions", {'actions': [{'type': 'key', 'id': 'sidebar-keyboard', 'actions': actions}]})

    def focus_handle(side):
        g['execute']("document.querySelector('[data-sidebar-resize='+arguments[0]+']').focus();return true;", side, idempotent=True)

    def pointer(side, delta, release=True):
        point = g['read']("const r=document.querySelector('[data-sidebar-resize='+arguments[0]+']').getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+Math.min(70,r.height/2))};", side)
        dx, dy = (0, delta) if side == 'height' else (delta, 0)
        actions = [{'type': 'pointerMove', 'x': point['x'], 'y': point['y']}, {'type': 'pointerDown', 'button': 0}, {'type': 'pointerMove', 'duration': 200, 'x': point['x'] + dx, 'y': point['y'] + dy}]
        if release:
            actions.append({'type': 'pointerUp', 'button': 0})
        g['request']('POST', f"/session/{g['session']}/actions", {'actions': [{'type': 'pointer', 'id': 'sidebar-pointer', 'parameters': {'pointerType': 'mouse'}, 'actions': actions}]})

    def retained():
        return g['read']("return window.__sidebarReviewMain===document.querySelector('.content-area') && window.__sidebarReviewTerminal===document.querySelector('.terminal-host:not([hidden])');")

    try:
        if g['shown']('.modal'):
            g['click']('[data-action="close-modal"]')
        assert g['shown']('.workspace-nav'), 'run sidebar review on an active remote workspace'
        g['click']('[data-view="terminal"]')
        g['wait'](lambda: g['shown']('.terminal-host'), 'remote terminal ready for sidebar layout review')
        g['request']('POST', f"/session/{g['session']}/window/rect", {'width': 1200, 'height': 780})
        layout('sidebar-width = 260\nsidebar-collapsed = false\n')
        g['wait'](lambda: width('connections') == 260, 'external sidebar config applies live')
        g['execute']("window.__sidebarReviewMain=document.querySelector('.content-area');window.__sidebarReviewTerminal=document.querySelector('.terminal-host:not([hidden])');return true;")
        before = path.read_text()
        pointer('connections', 70, release=False)
        assert path.read_text() == before, 'resize must not write config during pointer movement'
        assert width('connections') == 330
        g['request']('POST', f"/session/{g['session']}/actions", {'actions': [{'type': 'pointer', 'id': 'sidebar-pointer', 'parameters': {'pointerType': 'mouse'}, 'actions': [{'type': 'pointerUp', 'button': 0}]}]})
        g['wait'](lambda: 'sidebar-width = 330' in path.read_text(), 'pointer width committed to main config')
        assert retained(), 'pointer resizing replaced content or terminal DOM'

        focus_handle('connections')
        key('\ue014', up=False)
        assert width('connections') == 340
        key('\ue00c')  # Escape rolls back the pending key gesture.
        key('\ue014', down=False)
        assert width('connections') == 330 and 'sidebar-width = 330' in path.read_text()
        focus_handle('connections')
        key('\ue014')
        g['wait'](lambda: width('connections') == 340 and 'sidebar-width = 340' in path.read_text(), 'connection keyboard separator width persists')
        assert retained(), 'keyboard resizing replaced terminal DOM'
        g['check']('the native sidebar separator resizes with pointer and keyboard, commit only on release, and Escape rolls back')

        def divider_top():
            return g['read']("return document.querySelector('[data-sidebar-resize=height]').getBoundingClientRect().top;")
        original_top = divider_top()
        pointer('height', -60)
        g['wait'](lambda: divider_top() <= original_top - 50 and 'sidebar-connections-height = ' in path.read_text(), 'vertical divider commits when released')
        g['click']('[data-sidebar-tree-toggle]')
        painted_layout(g, lambda: not g['shown']('#connections-tree'), 'Connections disclosure closes just the list')
        assert g['shown']('.server-rail-foot [data-library-page="monitor"]') and retained()
        g['screenshot']('host-terminal-connections-collapsed.png')
        g['click']('[data-sidebar-tree-toggle]')
        painted_layout(g, lambda: g['shown']('#connections-tree'), 'Connections disclosure restores the list')
        assert divider_top() <= original_top - 50 and retained()
        g['check']('connection list collapses independently and its saved divider preserves Manage, Utilities and the host terminal')

        g['click']('[data-sidebar-toggle="connections"]')
        painted_layout(g, lambda: compact('connections') and width('connections') == 48, 'compact connection rail')
        g['wait'](lambda: 'sidebar-collapsed = true' in path.read_text(), 'desktop collapse is persisted')
        assert g['shown']('[data-sidebar-compact] [data-action="add-server"]')
        assert g['shown']('[data-sidebar-compact] [data-action="workspace-library"]')
        assert g['shown']('.workspace-header [data-action="credential-settings"]')
        assert g['shown']('.workspace-nav [data-view="terminal"]')
        assert not g['shown']('[data-sidebar-expanded] input')
        assert g['read']("return document.querySelector('[data-sidebar-resize]').tabIndex===-1 && document.querySelector('[data-sidebar-compact] [data-sidebar-toggle]').getAttribute('aria-expanded')==='false';")
        g['screenshot']('sidebar-desktop-compact.png')
        g['click']('[data-sidebar-search]')
        painted_layout(g, lambda: not compact('connections') and g['read']("return document.activeElement?.dataset.field==='server-search';"), 'compact search expands and focuses the connection search')
        assert retained()
        g['click']('[data-sidebar-reset="connections"]')
        g['wait'](lambda: width('connections') == 238 and 'sidebar-width = 238' in path.read_text(), 'width reset persists the default')
        assert retained()
        g['check']('compact rail keeps library actions and primary host navigation accessible without replacing workspace DOM')

        g['request']('POST', f"/session/{g['session']}/window/rect", {'width': 640, 'height': 480})
        geometry = g['read']("const main=document.querySelector('.main-area').getBoundingClientRect(), app=document.querySelector('.app-shell');return {main:main.width,right:main.right,viewport:innerWidth,overflow:app.scrollWidth-app.clientWidth};")
        assert geometry['main'] >= 319 and geometry['right'] <= geometry['viewport'] + 1, geometry
        assert geometry['overflow'] <= 1, geometry
        painted_layout(g, lambda: compact('connections') and width('connections') == 48, 'narrow window uses the compact rail')
        before = path.read_text()
        g['click']('[data-sidebar-search]')
        painted_layout(g, lambda: g['read']("return document.querySelector('.server-rail').dataset.overlay==='true' && document.activeElement?.dataset.field==='server-search';"), 'narrow search opens the library over the workspace')
        assert path.read_text() == before
        g['screenshot']('sidebar-narrow-expanded.png')
        key('\ue00c')
        g['wait'](lambda: compact('connections'), 'Escape dismisses the narrow overlay')
        g['request']('POST', f"/session/{g['session']}/window/rect", {'width': 1200, 'height': 780})
        g['wait'](lambda: width('connections') == 238, 'preferred width recovers on desktop')
        assert retained()
        g['screenshot']('sidebar-desktop-expanded.png')
        g['check']('640px native window temporarily collapses the library and restores its desktop width when enlarged')

        # Settings navigation renders the application shell. The connection list
        # and its rows should remain mounted when their model has not changed.
        g['execute']("window.__sidebarReviewList=document.querySelector('.server-list');window.__sidebarReviewRows=[...document.querySelectorAll('.server-item')];return true;")
        g['click']('[data-action="credential-settings"]')
        g['wait'](lambda: g['shown']('.modal-settings'), 'Settings renders over the remote workspace')
        g['click']('[data-settings-page="terminal"]')
        g['click']('[data-action="close-modal"]')
        assert g['read']("return window.__sidebarReviewList===document.querySelector('.server-list') && window.__sidebarReviewRows.length>0 && window.__sidebarReviewRows.every(row=>row===document.querySelector('.server-item[data-server-id=\"'+CSS.escape(row.dataset.serverId)+'\"]'));"), 'unrelated full renders replaced connection rows'
        assert g['read']("return window.__sidebarReviewTerminal===document.querySelector('.terminal-host:not([hidden])');"), 'Settings replaced the active terminal'
        g['check']('Settings open, page navigation and close retain existing connection rows and the active terminal')
    except Exception:
        # Capture the live failure before restoring the isolated preferences.
        try:
            g['screenshot']('sidebar-failure.png')
            evidence = {'config': path.read_text(), 'dom': g['read']("return {panels:[...document.querySelectorAll('[data-sidebar]')].map(el=>({side:el.dataset.sidebar,compact:el.dataset.compact,width:el.getBoundingClientRect().width})),text:document.querySelector('.app-toast')?.textContent,error:document.querySelector('.error-banner,.inline-error')?.textContent};")}
            (g['artifacts'] / 'sidebar-failure.json').write_text(json.dumps(evidence, indent=2))
        except Exception as capture_error:
            print(f'Sidebar evidence observation: {capture_error}', file=sys.stderr)
        raise
    finally:
        # Release partial gestures even on assertion failure. Restore the owned
        # file/window independently, preserving any original test failure.
        failing = sys.exc_info()[0] is not None
        cleanup = [
            lambda: g['request']('DELETE', f"/session/{g['session']}/actions"),
            lambda: path.write_text(original),
            lambda: g['request']('POST', f"/session/{g['session']}/window/rect", rect),
            lambda: g['execute']("delete window.__sidebarReviewMain;delete window.__sidebarReviewTerminal;delete window.__sidebarReviewList;delete window.__sidebarReviewRows;return true;"),
        ]
        errors = []
        for restore in cleanup:
            try:
                restore()
            except Exception as error:
                errors.append(error)
        if errors:
            if not failing:
                raise errors[0]
            print(f'Sidebar cleanup observations: {errors}', file=sys.stderr)
