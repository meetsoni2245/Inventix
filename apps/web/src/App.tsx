import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';

function Home() {
  return <h1>Inventix Dashboard</h1>;
}

function Products() {
  return <h1>Products</h1>;
}

function Inventory() {
  return <h1>Inventory</h1>;
}

export default function App() {
  return (
    <BrowserRouter>
      <nav>
        <Link to="/">Dashboard</Link> | <Link to="/products">Products</Link> |{' '}
        <Link to="/inventory">Inventory</Link>
      </nav>

      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/products" element={<Products />} />
        <Route path="/inventory" element={<Inventory />} />
      </Routes>
    </BrowserRouter>
  );
}