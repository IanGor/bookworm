const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('bookworm', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('books', { keyPath: 'id' });
    request.result.createObjectStore('files');
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function transact(names, mode, action) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(names, mode);
    const store = name => transaction.objectStore(name);
    const request = action(store);
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

export const books = () => transact(['books'], 'readonly', store => store('books').getAll());
export const bookFile = id => transact(['files'], 'readonly', store => store('files').get(id));
export const saveBook = book => transact(['books'], 'readwrite', store => store('books').put(book));
export const addBook = (book, file) => transact(['books', 'files'], 'readwrite', store => {
  store('books').add(book);
  store('files').add(file, book.id);
});
export const deleteBook = id => transact(['books', 'files'], 'readwrite', store => {
  store('books').delete(id);
  store('files').delete(id);
});
export const customFonts = () => transact(['files'], 'readonly', store => store('files').get('custom-fonts'));
export const saveFonts = fonts => transact(['files'], 'readwrite', store => store('files').put(fonts, 'custom-fonts'));
export const latestReport = () => transact(['files'], 'readonly', store => store('files').get('last-report'));
export const saveReport = report => transact(['files'], 'readwrite', store => store('files').put(report, 'last-report'));
