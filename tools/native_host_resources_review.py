"""Read and page host inventory over authenticated SSH in native WebKit."""
import os
import time


def run(h, server_id):
    click, wait, read = (h[key] for key in ('click', 'wait', 'read'))
    size = 145
    load = h['fixture_root'] / 'resource-inventory-count'
    load.write_text(str(size))
    panel = f'[data-host-resources="{server_id}"]'

    def entries(expected):
        return read("""
            const panel = document.querySelector(arguments[0]);
            if (!panel) return false;
            const ids = [...panel.querySelectorAll('[data-action=host-resource-container-logs]')]
                .map(button => button.dataset.resourceContainer);
            return ids.length === arguments[1] && new Set(ids).size === ids.length
                && panel.querySelector('[aria-label^="Refresh resources"]').getAttribute('aria-disabled') !== 'true';
        """, panel, expected)

    def open_host_menu():
        row = f'.server-item[data-server-id="{server_id}"]'
        h['execute']('''
            const row = document.querySelector(arguments[0]);
            row.focus();
            row.querySelector('[data-workspace-menu]').click();
            return true;
        ''', row)

    def close_tree():
        h['execute']("document.querySelector(arguments[0]).click(); return true;",
                     f'{panel} [data-action="discover-host-resources"]')
        wait(lambda: not h['shown'](panel), 'resource tree collapses')

    try:
        # Discovery belongs to the selected library row even from the Local workspace.
        h['open_local']()
        open_host_menu()
        started = time.monotonic()
        click(f'.workspace-menu [data-action="discover-host-resources"][data-resource-host="{server_id}"]')
        wait(lambda: entries(60) and h['shown'](f'{panel} [data-resource-project]'),
             'container page and Compose project discovered')
        h['check_layout']('.server-rail-flyout', 'container-resource-sidebar')
        first_page = time.monotonic() - started
        assert h['shown'](f'{panel} [aria-label="Ports for fixture-worker-000"]')
        assert read("return document.querySelector(arguments[0])?.disabled;", f'{panel} [data-action="host-resource-shell"][data-resource-container="resource-001"]')
        assert read("return document.querySelector('.workspace-tab-local').classList.contains('active');")
        for expected in [120, size]:
            click(f'{panel} [data-action="more-host-containers"]')
            wait(lambda: entries(expected), f'{expected} unique containers in the resource tree')
        assert not h['shown'](f'{panel} [data-action="more-host-containers"]')
        wait(lambda: read("return document.querySelector(arguments[0])?.textContent.includes('1 running');", panel),
             'Compose status is rendered')

        click(f'{panel} [data-action="refresh-host-resources"]')
        wait(lambda: entries(60), 'refresh replaces accumulated pages')
        click(f'{panel} [data-action="host-resource-container-logs"][data-resource-container="resource-000"]')
        wait(lambda: read("return document.querySelector('.content-area')?.textContent.includes('fixture resource stdout');"),
             'resource logs open on the originating host')
        h['check_layout']('.content-area', 'populated-container-logs')
        close_tree()
        load.unlink()
        click('.content-area [data-action="refresh"]')
        wait(lambda: read("return document.querySelector('.content-area')?.textContent.includes('fixture-web');"),
             'ordinary container fixture restored for subsequent smoke coverage')
        h['select_server_view']('terminal')
        h['check'](f'native authenticated host discovery paged {size} containers, displayed Compose and opened logs (first page {first_page:.2f}s)')
    finally:
        load.unlink(missing_ok=True)

    if os.environ.get('TERNWAY_QA_DOCKER_LIVE') == '1':
        marker = h['fixture_root'] / 'read-live-docker'
        marker.touch()
        try:
            open_host_menu()
            click(f'.workspace-menu [data-action="discover-host-resources"][data-resource-host="{server_id}"]')
            # Opening the cached tree preserves its last synthetic snapshot.
            click(f'{panel} [data-action="refresh-host-resources"]')
            wait(lambda: read("""
                const rows = [...document.querySelectorAll(arguments[0] + ' [data-resource-container]')];
                return rows.length > 0 && rows.every(row => /^[a-f0-9]{12,64}$/.test(row.dataset.resourceContainer));
            """, panel), 'actual local Docker container IDs arrived through SSH')
            close_tree()
            h['check']('read-only live Docker inventory arrived over authenticated SSH')
        finally:
            marker.unlink(missing_ok=True)
