<?php
/**
 * Values that pass through functions, objects and frameworks
 * Tests: data flow between functions, checks, WordPress, Laravel, ignore comments
 */

// --- SAFE QUERIES ---

// A check that ends the request
if (!ctype_digit($_GET['page'])) {
	exit('Bad request');
}
$pdo->query("SELECT id, title FROM posts LIMIT 20 OFFSET " . $_GET['page']);

// A list of allowed values
$order = in_array($_GET['order'], ['title', 'created_at'], true) ? $_GET['order'] : 'id';
$pdo->query("SELECT id, title FROM posts ORDER BY $order");

// WordPress
$wpdb->get_results($wpdb->prepare("SELECT id FROM {$wpdb->posts} WHERE post_author = %d", $_GET['author']));

// Laravel with bindings
DB::select('SELECT id, email FROM users WHERE email = ?', [$request->input('email')]);


// --- UNSAFE QUERIES ---

// Input that arrives through a function of the same file
function searchTerm(): string
{
	return trim($_GET['q'] ?? '');
}
$pdo->query("SELECT id FROM posts WHERE title LIKE '%" . searchTerm() . "%'");

// Input that is kept in an object
class PostFilter
{
	private array $conditions = [];

	public function where(string $condition): self
	{
		$this->conditions[] = $condition;
		return $this;
	}

	public function sql(): string
	{
		return implode(' AND ', $this->conditions);
	}
}
$filter = (new PostFilter())->where("status = 'published'")->where("author = " . $_POST['author']);
$pdo->query("SELECT id FROM posts WHERE " . $filter->sql());

// Escaped, but not inside quotes
$id = mysqli_real_escape_string($link, $_GET['id']);
mysqli_query($link, "SELECT id FROM users WHERE id = $id");

// WordPress without prepare()
$wpdb->query("DELETE FROM {$wpdb->posts} WHERE ID = " . $_GET['id']);

// Laravel raw expression
User::whereRaw("email = '" . $request->input('email') . "'")->get();


// --- SILENCED ---

// sqlens-ignore-next-line SELECT_STAR -- the export needs every column
$pdo->query("SELECT * FROM posts WHERE id = 1");
