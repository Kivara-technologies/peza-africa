// Categories that have their own indexable page at /{slug}. Others open as /shop?cat={slug}.
export const SEO_CATEGORIES: Record<string, string> = {
  electronics: "Electronics", home: "Home & Living", fashion: "Fashion", groceries: "Groceries",
  auto: "Auto Parts", beauty: "Beauty", "baby-kids": "Baby & Kids", agro: "Agro & Farming",
  "phones-tablets": "Phones & Tablets", laptops: "Laptops", gaming: "Gaming", "car-audio-electronics": "Car Audio & Electronics",
  "kitchen-appliances": "Kitchen Appliances", "home-decor": "Home Decor", garden: "Garden", "diy-tools": "DIY Tools & Machinery",
  "womens-watches": "Women's Watches", "mens-watches": "Men's Watches", "womens-perfume": "Women's Perfume", "mens-perfume": "Men's Perfume",
  makeup: "Makeup", skincare: "Skincare", "health-personal-care": "Health & Personal Care", "baby-toddler": "Baby & Toddler", toys: "Toys",
  books: "Books", "sports-fitness": "Sports & Fitness", "outdoor-camping": "Outdoor & Camping",
};

/** A crawlable link to a category. */
export const categoryPath = (slug: string): string => (SEO_CATEGORIES[slug] ? `/${slug}` : `/shop?cat=${encodeURIComponent(slug)}`);
