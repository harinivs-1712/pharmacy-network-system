const apiHost = window.location.hostname || "localhost";
const apiPort = process.env.REACT_APP_API_PORT || "5000";

export const API_BASE_URL =
  process.env.REACT_APP_API_URL || `http://${apiHost}:${apiPort}`;

export const getMedicineImageUrl = (image) => {
  if (!image) return `${API_BASE_URL}/images/default.jpg`;

  if (!/^https?:\/\//i.test(image)) {
    const imagePath = image.startsWith("/") ? image : `/images/${image}`;
    return `${API_BASE_URL}${imagePath}`;
  }

  const imageUrl = new URL(image);
  if (["localhost", "127.0.0.1", "0.0.0.0"].includes(imageUrl.hostname)) {
    return `${API_BASE_URL}${imageUrl.pathname}`;
  }

  return image;
};
