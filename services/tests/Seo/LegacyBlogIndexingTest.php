<?php

declare(strict_types=1);

use PHPUnit\Framework\Attributes\RunTestsInSeparateProcesses;
use PHPUnit\Framework\TestCase;

// Minimal CI boundary doubles exercise the real controller without a live DB.
class CI_Controller
{
    public $main_model;
    public $output;
}

class BlogNotFound extends RuntimeException {}

function show_404(): void
{
    throw new BlogNotFound();
}

function base_url(string $path = ''): string
{
    return 'https://bethanyhouse.co.ke/' . $path;
}

#[RunTestsInSeparateProcesses]
final class LegacyBlogIndexingTest extends TestCase
{
    private function controller(object $model): Home
    {
        if (!defined('BASEPATH')) {
            define('BASEPATH', __DIR__);
        }
        require_once __DIR__ . '/../../../application/controllers/Home.php';
        $controller = (new ReflectionClass(Home::class))->newInstanceWithoutConstructor();
        $controller->main_model = $model;
        return $controller;
    }

    public function testMissingArticleReturns404BeforeRendering(): void
    {
        $controller = $this->controller(new class {
            public function get_blog_article($slug): array { return []; }
        });
        $this->expectException(BlogNotFound::class);
        $controller->blog_article('missing');
    }

    public function testMissingCategoryReturns404BeforeRendering(): void
    {
        $controller = $this->controller(new class {
            public function get_global_meta(): array { return []; }
            public function get_blog_category($slug): array { return []; }
        });
        $this->expectException(BlogNotFound::class);
        $controller->blog_category('missing');
    }

    public function testBlogSitemapUsesPublishedArticleReferencesAndEscapesUrls(): void
    {
        $controller = $this->controller(new class {
            public function get_blog_articles(): array
            {
                return ['records' => [(object) ['blog_article_reference_id' => 'valid-post'], (object) ['blog_article_reference_id' => 'special & post']]];
            }
        });
        $controller->output = new class {
            public string $type = '';
            public string $body = '';
            public function set_content_type($type, $charset): self { $this->type = $type; return $this; }
            public function set_output($body): void { $this->body = $body; }
        };
        $controller->blog_sitemap();
        self::assertSame('application/xml', $controller->output->type);
        $xml = simplexml_load_string($controller->output->body);
        self::assertNotFalse($xml);
        self::assertSame('https://bethanyhouse.co.ke/blog', (string) $xml->url[0]->loc);
        self::assertSame('https://bethanyhouse.co.ke/blog/valid-post', (string) $xml->url[1]->loc);
        self::assertSame('https://bethanyhouse.co.ke/blog/special%20%26%20post', (string) $xml->url[2]->loc);
    }
}
