#!/usr/bin/env python3
"""Read-only public indexing health checks, used after deploy and on a schedule."""
import argparse
import concurrent.futures
import html.parser
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET

NS = '{http://www.sitemaps.org/schemas/sitemap/0.9}'


class Metadata(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.canonicals = []
        self.robots = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'link' and attrs.get('rel') == 'canonical':
            self.canonicals.append(attrs.get('href', ''))
        if tag == 'meta' and attrs.get('name') == 'robots':
            self.robots.append(attrs.get('content', '').lower())


def request(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'Bethany House indexing monitor'})
    try:
        with urllib.request.urlopen(req, timeout=25) as response:
            return response.status, response.geturl(), response.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as error:
        return error.code, error.geturl(), ''


def sitemap(url):
    status, _, body = request(url)
    if status != 200:
        raise RuntimeError(f'{url}: HTTP {status}')
    urls = [node.text for node in ET.fromstring(body).findall(f'{NS}url/{NS}loc')]
    if not urls or len(urls) != len(set(urls)):
        raise RuntimeError(f'{url}: empty or duplicate sitemap')
    return urls


def check_page(url):
    status, final, body = request(url)
    metadata = Metadata()
    metadata.feed(body)
    if status != 200 or final.rstrip('/') != url.rstrip('/'):
        raise RuntimeError(f'{url}: HTTP {status}, final URL {final}')
    if len(metadata.canonicals) != 1 or metadata.canonicals[0].rstrip('/') != url.rstrip('/'):
        raise RuntimeError(f'{url}: unexpected canonical {metadata.canonicals}')
    if any('noindex' in value for value in metadata.robots):
        raise RuntimeError(f'{url}: sitemap URL marked noindex')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--base', default='https://bethanyhouse.co.ke')
    parser.add_argument('--all', action='store_true', help='Check every sitemap entry')
    args = parser.parse_args()
    base = args.base.rstrip('/')
    products = sitemap(base + '/sitemap.xml')
    blogs = sitemap(base + '/blog/sitemap.xml')
    if not any('/product/' in url for url in products) or not any('/blog/' in url for url in blogs):
        raise RuntimeError('Expected published product and blog pages in sitemaps')
    if any(not url.startswith(base + '/') and url != base for url in products + blogs):
        raise RuntimeError('Foreign sitemap URL')
    urls = products + blogs if args.all else [base, base + '/shop', *[url for url in products if '/category/' in url], next(url for url in products if '/product/' in url), *blogs]
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as executor:
        list(executor.map(check_page, urls))
    for path in ('/blog/seo-monitor-nonexistent-article', '/blog/category/seo-monitor-nonexistent-category', '/category/seo-monitor-nonexistent-category', '/product/seo-monitor-nonexistent-product'):
        status, _, _ = request(base + path)
        if status != 404:
            raise RuntimeError(f'{path}: expected 404, got {status}')
    status, _, body = request(base + '/shop?price=under-1k&avail=mto&sort=hot')
    metadata = Metadata()
    metadata.feed(body)
    if status != 200 or not any('noindex' in value for value in metadata.robots):
        raise RuntimeError('Filtered shop must return 200 with noindex')
    print(f'Indexing checks passed: {len(urls)} public pages, {len(products)} storefront and {len(blogs)} blog sitemap entries, four missing routes and filtered shop.')


if __name__ == '__main__':
    main()
