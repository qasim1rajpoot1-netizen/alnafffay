from flask import Flask, render_template, request, redirect, url_for, session, flash
import sqlite3, os, secrets
from werkzeug.security import generate_password_hash, check_password_hash

BASE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(BASE, "database.db")
app = Flask(__name__)
app.secret_key = os.environ.get("SECRET_KEY", secrets.token_hex(32))

def db():
    c = sqlite3.connect(DB)
    c.row_factory = sqlite3.Row
    return c

def init_db():
    c = db()
    c.executescript("""
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        phone TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        is_admin INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        quality TEXT,
        article TEXT,
        color TEXT,
        rate REAL DEFAULT 0,
        unit TEXT DEFAULT 'Thaan',
        stock REAL DEFAULT 0,
        image TEXT DEFAULT '',
        active INTEGER DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        address TEXT,
        city TEXT,
        total REAL DEFAULT 0,
        status TEXT DEFAULT 'Pending',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS order_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id INTEGER,
        product_id INTEGER,
        product_name TEXT,
        quantity REAL,
        rate REAL,
        amount REAL
    );
    """)
    admin = c.execute("SELECT id FROM users WHERE phone=?", ("admin",)).fetchone()
    if not admin:
        c.execute("INSERT INTO users(name,phone,password,is_admin) VALUES(?,?,?,1)",
                  ("Administrator", "admin", generate_password_hash("admin123")))
    if c.execute("SELECT COUNT(*) n FROM products").fetchone()["n"] == 0:
        c.executemany("""INSERT INTO products
        (name,quality,article,color,rate,unit,stock,image)
        VALUES(?,?,?,?,?,?,?,?)""", [
            ("Premium Fabric","Full","ABC-101","White",4500,"Thaan",50,""),
            ("Classic Fabric","Regular","ABC-102","Blue",3800,"Thaan",80,"")
        ])
    c.commit(); c.close()

@app.route("/")
def home():
    c=db(); products=c.execute("SELECT * FROM products WHERE active=1 ORDER BY id DESC LIMIT 8").fetchall(); c.close()
    return render_template("index.html", products=products)

@app.route("/products")
def products():
    q=request.args.get("q","").strip()
    c=db()
    if q:
        items=c.execute("SELECT * FROM products WHERE active=1 AND (name LIKE ? OR article LIKE ? OR quality LIKE ?)",(f"%{q}%",f"%{q}%",f"%{q}%")).fetchall()
    else:
        items=c.execute("SELECT * FROM products WHERE active=1 ORDER BY id DESC").fetchall()
    c.close()
    return render_template("products.html", products=items, q=q)

@app.route("/product/<int:pid>")
def product(pid):
    c=db(); p=c.execute("SELECT * FROM products WHERE id=? AND active=1",(pid,)).fetchone(); c.close()
    if not p: return "Product not found",404
    return render_template("product.html", p=p)

@app.route("/cart")
def cart():
    cart=session.get("cart",[])
    return render_template("cart.html", cart=cart, total=sum(x["amount"] for x in cart))

@app.post("/cart/add")
def add_cart():
    pid=int(request.form["product_id"]); qty=float(request.form.get("quantity",1))
    c=db(); p=c.execute("SELECT * FROM products WHERE id=? AND active=1",(pid,)).fetchone(); c.close()
    if not p: return redirect(url_for("products"))
    cart=session.get("cart",[])
    cart.append({"product_id":p["id"],"name":p["name"],"rate":p["rate"],"unit":p["unit"],"quantity":qty,"amount":p["rate"]*qty})
    session["cart"]=cart
    return redirect(url_for("cart"))

@app.post("/cart/remove/<int:index>")
def remove_cart(index):
    cart=session.get("cart",[])
    if 0 <= index < len(cart): cart.pop(index)
    session["cart"]=cart
    return redirect(url_for("cart"))

@app.route("/checkout", methods=["GET","POST"])
def checkout():
    cart=session.get("cart",[])
    if not cart: return redirect(url_for("products"))
    if request.method=="POST":
        name=request.form["name"]; phone=request.form["phone"]
        address=request.form["address"]; city=request.form["city"]
        total=sum(x["amount"] for x in cart)
        c=db()
        uid=session.get("user_id")
        cur=c.execute("""INSERT INTO orders(customer_id,name,phone,address,city,total)
                         VALUES(?,?,?,?,?,?)""",(uid,name,phone,address,city,total))
        oid=cur.lastrowid
        c.executemany("""INSERT INTO order_items(order_id,product_id,product_name,quantity,rate,amount)
                         VALUES(?,?,?,?,?,?)""",[(oid,x["product_id"],x["name"],x["quantity"],x["rate"],x["amount"]) for x in cart])
        c.commit(); c.close()
        session["cart"]=[]; return render_template("order_success.html", order_id=oid)
    return render_template("checkout.html", total=sum(x["amount"] for x in cart))

@app.route("/login", methods=["GET","POST"])
def login():
    if request.method=="POST":
        phone=request.form["phone"]; password=request.form["password"]
        c=db(); u=c.execute("SELECT * FROM users WHERE phone=?",(phone,)).fetchone(); c.close()
        if u and check_password_hash(u["password"],password):
            session["user_id"]=u["id"]; session["is_admin"]=bool(u["is_admin"])
            return redirect(url_for("admin_dashboard" if u["is_admin"] else "my_orders"))
        flash("Invalid login details")
    return render_template("login.html")

@app.get("/logout")
def logout():
    session.clear(); return redirect(url_for("home"))

@app.get("/my-orders")
def my_orders():
    if not session.get("user_id"): return redirect(url_for("login"))
    c=db(); orders=c.execute("SELECT * FROM orders WHERE customer_id=? ORDER BY id DESC",(session["user_id"],)).fetchall(); c.close()
    return render_template("orders.html",orders=orders)

def admin_required():
    return session.get("is_admin") is True

@app.get("/admin")
def admin_dashboard():
    if not admin_required(): return redirect(url_for("login"))
    c=db()
    stats={
      "products":c.execute("SELECT COUNT(*) n FROM products").fetchone()["n"],
      "orders":c.execute("SELECT COUNT(*) n FROM orders").fetchone()["n"],
      "customers":c.execute("SELECT COUNT(*) n FROM users WHERE is_admin=0").fetchone()["n"],
      "sales":c.execute("SELECT COALESCE(SUM(total),0) n FROM orders").fetchone()["n"]
    }
    orders=c.execute("SELECT * FROM orders ORDER BY id DESC LIMIT 10").fetchall(); c.close()
    return render_template("admin/dashboard.html",stats=stats,orders=orders)

@app.route("/admin/products",methods=["GET","POST"])
def admin_products():
    if not admin_required(): return redirect(url_for("login"))
    c=db()
    if request.method=="POST":
        c.execute("""INSERT INTO products(name,quality,article,color,rate,unit,stock)
                     VALUES(?,?,?,?,?,?,?)""",
                  (request.form["name"],request.form["quality"],request.form["article"],
                   request.form["color"],float(request.form["rate"]),request.form["unit"],float(request.form["stock"])))
        c.commit()
    products=c.execute("SELECT * FROM products ORDER BY id DESC").fetchall(); c.close()
    return render_template("admin/products.html",products=products)

@app.post("/admin/products/delete/<int:pid>")
def delete_product(pid):
    if not admin_required(): return redirect(url_for("login"))
    c=db(); c.execute("UPDATE products SET active=0 WHERE id=?",(pid,)); c.commit(); c.close()
    return redirect(url_for("admin_products"))

@app.post("/admin/orders/<int:oid>/status")
def order_status(oid):
    if not admin_required(): return redirect(url_for("login"))
    c=db(); c.execute("UPDATE orders SET status=? WHERE id=?",(request.form["status"],oid)); c.commit(); c.close()
    return redirect(url_for("admin_dashboard"))

if __name__ == "__main__":
    init_db()
    app.run(debug=True)
